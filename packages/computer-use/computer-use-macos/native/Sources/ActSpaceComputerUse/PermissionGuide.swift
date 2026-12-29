import AppKit
import Darwin

/// The permission probe runs as a child of the Desktop service. Only offer the
/// actual enclosing Desktop bundle (or its development ancestor), never a path
/// from a tool call, renderer, LaunchServices name search or previous install.
enum PermissionOwner {
    static func isDesktop(_ identifier: String) -> Bool {
        if identifier == "com.actspace.desktop" { return true }
        let prefix = "com.actspace.desktop.dev.w"
        let suffix = identifier.dropFirst(prefix.count)
        return identifier.hasPrefix(prefix) && suffix.count == 8 && suffix.allSatisfy { $0.isHexDigit }
    }

    static func current() -> URL? {
        var url = Bundle.main.executableURL?.resolvingSymlinksInPath()
        while let item = url, item.path != "/" {
            if item.pathExtension == "app", let id = Bundle(url: item)?.bundleIdentifier, isDesktop(id) {
                return item
            }
            url = item.deletingLastPathComponent()
        }
        var pid = getppid()
        for _ in 0..<6 where pid > 1 {
            if let app = NSRunningApplication(processIdentifier: pid), let id = app.bundleIdentifier,
               isDesktop(id), let url = app.bundleURL, Bundle(url: url)?.bundleIdentifier == id { return url }
            var info = proc_bsdinfo()
            let size = Int32(MemoryLayout<proc_bsdinfo>.size)
            guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { break }
            pid = pid_t(info.pbi_ppid)
        }
        return nil
    }
}

@MainActor
private final class DraggableApplication: NSView, NSDraggingSource {
    let url: URL
    let icon: NSImageView
    var dragging = false
    var dropped: ((Bool) -> Void)?

    init(url: URL) {
        self.url = url
        icon = NSImageView(image: NSWorkspace.shared.icon(forFile: url.path))
        super.init(frame: NSRect(x: 16, y: 16, width: 230, height: 46))
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.12).cgColor
        icon.frame = CGRect(x: 9, y: 6, width: 34, height: 34)
        addSubview(icon)
        let title = NSTextField(labelWithString: url.deletingPathExtension().lastPathComponent)
        title.font = .systemFont(ofSize: 14, weight: .medium)
        title.frame = CGRect(x: 51, y: 13, width: 146, height: 20)
        title.lineBreakMode = .byTruncatingTail
        addSubview(title)
        let grip = NSImageView()
        grip.image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: "拖动到权限列表")
        grip.frame = CGRect(x: 199, y: 14, width: 21, height: 18)
        addSubview(grip)
        toolTip = "拖到权限列表，或右键在 Finder 中显示"
    }

    required init?(coder: NSCoder) { nil }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {
        guard !dragging else { return }
        dragging = true
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        let point = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(CGRect(x: point.x - 18, y: point.y - 18, width: 36, height: 36), contents: icon.image)
        beginDraggingSession(with: [item], event: event, source: self)
    }
    override func rightMouseDown(with event: NSEvent) {
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        .copy
    }
    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
        window?.alphaValue = 0
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        dragging = false
        window?.alphaValue = 1
        dropped?(!operation.isEmpty)
    }
}

/// A bounded, user-initiated probe. A successful drop does not grant access.
@MainActor
final class PermissionGuide: NSObject {
    private let panel = NSPanel(contentRect: CGRect(x: 0, y: 0, width: 354, height: 130),
                                styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    private let row: DraggableApplication
    private let tip = NSTextField(wrappingLabelWithString: "")
    private var dismissed = false
    private var settingsID: CGWindowID?

    init(url: URL, permission: Permission) {
        row = DraggableApplication(url: url)
        super.init()
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.level = .normal
        panel.animationBehavior = .none
        let body = NSVisualEffectView(frame: CGRect(origin: .zero, size: panel.frame.size))
        body.material = .popover
        body.state = .active
        body.wantsLayer = true
        body.layer?.cornerRadius = 16
        body.layer?.masksToBounds = true
        panel.contentView = body
        let name = permission == .accessibility ? "辅助功能" : "屏幕录制"
        let title = NSTextField(labelWithString: "允许 ActSpace 使用" + name)
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        title.frame = CGRect(x: 18, y: 94, width: 320, height: 21)
        tip.frame = CGRect(x: 18, y: 66, width: 324, height: 23)
        tip.font = .systemFont(ofSize: 13)
        tip.textColor = .secondaryLabelColor
        tip.stringValue = "拖入权限列表并打开开关。已有此应用可直接开启。"
        row.dropped = { [weak self] dropped in
            self?.tip.stringValue = dropped ? "打开列表中的开关。如系统要求，请退出并重新打开。" : "未添加，请重新拖入，或右键在 Finder 中显示。"
        }
        let back = NSButton(title: "关闭", target: self, action: #selector(closeGuide))
        back.frame = CGRect(x: 256, y: 22, width: 84, height: 32)
        [title, tip, row, back].forEach { body.addSubview($0) }
    }

    @objc private func closeGuide() { dismissed = true }

    static func placement(size: CGSize, settings: CGRect, screen: CGRect) -> CGRect {
        let options = [
            CGPoint(x: settings.midX - size.width / 2, y: settings.minY - size.height - 8),
            CGPoint(x: settings.midX - size.width / 2, y: settings.maxY + 8),
            CGPoint(x: settings.maxX + 8, y: settings.midY - size.height / 2),
            CGPoint(x: settings.minX - size.width - 8, y: settings.midY - size.height / 2),
        ]
        for origin in options {
            let box = CGRect(origin: origin, size: size)
            if screen.contains(box) { return box.integral }
        }
        let x = min(screen.maxX - size.width, max(screen.minX, settings.midX - size.width / 2))
        let y = min(screen.maxY - size.height, max(screen.minY, settings.maxY - size.height - 16))
        return CGRect(origin: CGPoint(x: x, y: y), size: size).integral
    }

    private func followSettings() -> Bool {
        guard let settings = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first,
              let windows = try? Window.visible() else { return false }
        let candidates = windows.filter {
            $0.pid == settings.processIdentifier && $0.layer == 0 && $0.alpha > 0 &&
                (settingsID == nil || settingsID == $0.id)
        }
        guard let window = candidates.max(by: { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }) else { return false }
        let rect = CGRect(x: window.rect.minX, y: CGDisplayBounds(CGMainDisplayID()).height - window.rect.maxY,
                          width: window.rect.width, height: window.rect.height)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: rect.midX, y: rect.midY)) })
                ?? NSScreen.screens.first(where: { $0.frame.intersects(rect) }) else { return false }
        settingsID = window.id
        let frame = Self.placement(size: panel.frame.size, settings: rect, screen: screen.visibleFrame)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if !panel.isVisible { panel.order(.above, relativeTo: Int(window.id)) }
        return true
    }

    func run(_ permission: Permission) async throws {
        defer { panel.close() }
        for attempt in 0..<90 {
            try Task.checkCancellation()
            if dismissed || permission.granted { return }
            if !row.dragging, !followSettings(), settingsID != nil || attempt >= 4 { return }
            try await Task.sleep(for: .seconds(1))
        }
    }
}
