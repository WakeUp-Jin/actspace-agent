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

/// Never dismiss someone else's Settings window. The same window ID survives
/// navigation, so a PID and geometry alone cannot identify the permission page.
struct PermissionPage {
    let permission: Permission
    let openedNewSettings: Bool
    private(set) var windowID: CGWindowID?

    mutating func follow(_ id: CGWindowID) -> Bool {
        guard windowID == nil || windowID == id else { return false }
        windowID = id
        return true
    }

    private func matches(_ title: String) -> Bool {
        switch permission {
        case .accessibility:
            return ["辅助功能", "輔助使用", "Accessibility"].contains(title)
        case .screenRecording:
            return ["录屏与系统录音", "屏幕与系统音频录制", "屏幕录制", "螢幕與系統音訊錄製", "螢幕錄製",
                    "Screen & System Audio Recording", "Screen Recording"].contains(title)
        }
    }

    func canReturn(granted: Bool, settingsActive: Bool, windows: [CGWindowID], title: String?) -> Bool {
        guard granted, openedNewSettings, settingsActive, let windowID, windows == [windowID],
              let title, matches(title) else { return false }
        return true
    }
}

/// A bounded, user-initiated probe. A successful drop does not grant access.
@MainActor
final class PermissionGuide: NSObject {
    private static let settingsID = "com.apple.systempreferences"
    private let panel = NSPanel(contentRect: CGRect(x: 0, y: 0, width: 354, height: 130),
                                styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    private let row: DraggableApplication
    private let tip = NSTextField(wrappingLabelWithString: "")
    private var dismissed = false

    static func present(_ permission: Permission, pane: URL) async {
        let owner = PermissionOwner.current()
        let previous = NSWorkspace.shared.frontmostApplication
        let isNew = NSRunningApplication.runningApplications(withBundleIdentifier: settingsID).isEmpty
        guard !permission.granted, !Task.isCancelled,
              let settings = try? await NSWorkspace.shared.open(pane, configuration: .init()),
              settings.bundleIdentifier == settingsID, let owner, !Task.isCancelled else { return }
        let guide = PermissionGuide(url: owner, permission: permission)
        let page = PermissionPage(permission: permission, openedNewSettings: isNew)
        let desktop = previous?.bundleURL?.resolvingSymlinksInPath() == owner.resolvingSymlinksInPath() ? previous : nil
        await guide.run(page, settings: settings, returnTo: desktop, granted: { permission.granted })
    }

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

    private func followSettings(_ window: Window) {
        let rect = CGRect(x: window.rect.minX, y: CGDisplayBounds(CGMainDisplayID()).height - window.rect.maxY,
                          width: window.rect.width, height: window.rect.height)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: rect.midX, y: rect.midY)) })
                ?? NSScreen.screens.first(where: { $0.frame.intersects(rect) }) else { return }
        let frame = Self.placement(size: panel.frame.size, settings: rect, screen: screen.visibleFrame)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if !panel.isVisible { panel.order(.above, relativeTo: Int(window.id)) }
    }

    var isVisible: Bool { panel.isVisible }

    // Only inspect the linked app's normal windows. A sheet or a second
    // window must prevent hiding the whole application.
    private func windows(of settings: NSRunningApplication) -> [(window: Window, title: String?)] {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                              kCGNullWindowID) as? [[String: Any]] ?? []
        return rows.compactMap { info in
            guard info[kCGWindowOwnerPID as String] as? pid_t == settings.processIdentifier,
                  let item = try? Window(info), item.layer == 0, item.alpha > 0 else { return nil }
            return (item, info[kCGWindowName as String] as? String)
        }
    }

    func run(_ initial: PermissionPage, settings: NSRunningApplication, returnTo desktop: NSRunningApplication?,
             granted: () -> Bool) async {
        defer { panel.close() }
        var page = initial
        let start = ContinuousClock.now
        while ContinuousClock.now - start < .seconds(90) {
            guard !Task.isCancelled, !dismissed, !settings.isTerminated else { return }
            let effective = granted()
            if effective { panel.orderOut(nil) }
            if !row.dragging && settings.isActive {
                let candidates = windows(of: settings)
                if let main = candidates.max(by: { $0.window.rect.width * $0.window.rect.height <
                                                    $1.window.rect.width * $1.window.rect.height }) {
                    guard page.follow(main.window.id) else { return }
                    if effective {
                        guard page.canReturn(granted: effective, settingsActive: settings.isActive,
                                             windows: candidates.map { $0.window.id }, title: main.title),
                              !Task.isCancelled, let desktop, !desktop.isTerminated else { return }
                        // Hiding can complete asynchronously even when hide() reports false.
                        // Request both changes once, without forcing activation or retrying later.
                        settings.hide()
                        desktop.activate(options: [])
                        return
                    }
                    followSettings(main.window)
                } else if page.windowID != nil { return }
            } else if page.windowID != nil && !row.dragging {
                // Do not cover another app or bring Settings back after switching away.
                return
            }
            if effective || (page.windowID == nil && ContinuousClock.now - start >= .seconds(4)) { return }
            try? await Task.sleep(for: .milliseconds(400))
        }
    }
}
