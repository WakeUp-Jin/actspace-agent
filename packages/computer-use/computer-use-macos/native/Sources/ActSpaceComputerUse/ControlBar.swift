import AppKit

private final class ControlButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// The cursor surface remains click-through. Only this small, non-key panel is
// interactive. Text on its controls is local, never supplied by a model.
@MainActor
final class ControlBar: NSPanel {
    enum State: Equatable {
        case working(String), paused(takenOver: Bool), awaitingApproval, direct
    }
    var onPause: () -> Void = {}
    var onResume: () -> Void = {}
    var onStop: () -> Void = {}
    private(set) var state = State.working("正在观察窗口")
    private let titleLabel = NSTextField(labelWithString: "")
    private let icon = NSImageView()
    private let dot = NSView()
    private let primary = ControlButton()
    private let stopButton = ControlButton()
    private var anchor: CGRect?
    private var relativeTo: CGWindowID?
    var visibleID: CGWindowID? {
        isVisible && windowNumber > 0 ? CGWindowID(exactly: windowNumber) : nil
    }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        isExcludedFromWindowsMenu = true
        animationBehavior = .none
        sharingType = .none
        collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        level = .normal
        let view = NSView()
        contentView = view
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor(srgbRed: 0.145, green: 0.145, blue: 0.165, alpha: 0.98).cgColor
        view.layer?.cornerRadius = 22
        view.layer?.borderWidth = 1
        view.layer?.borderColor = NSColor.white.withAlphaComponent(0.23).cgColor
        icon.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: "操控电脑")
        icon.contentTintColor = .white
        icon.frame = CGRect(x: 15, y: 13, width: 18, height: 18)
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 3.5
        dot.frame = CGRect(x: 28, y: 24, width: 7, height: 7)
        titleLabel.textColor = .white
        titleLabel.font = .systemFont(ofSize: 13, weight: .medium)
        titleLabel.lineBreakMode = .byTruncatingTail
        for item in [icon, dot, titleLabel, primary, stopButton] { view.addSubview(item) }
        for button in [primary, stopButton] {
            button.target = self
            button.isBordered = false
            button.focusRingType = .none
            button.font = .systemFont(ofSize: 13, weight: .semibold)
            button.contentTintColor = .white
            button.wantsLayer = true
            button.layer?.cornerRadius = 15
        }
        stopButton.action = #selector(stopControl)
        primary.action = #selector(performPrimary)
        configure(stopButton, "停止操控", symbol: "stop.fill")
        update(state)
    }

    private func configure(_ button: NSButton, _ label: String, symbol: String? = nil, highlight: Bool = false) {
        button.toolTip = label
        button.setAccessibilityLabel(label)
        button.image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: label) }
        button.imagePosition = symbol == nil ? .noImage : .imageOnly
        button.attributedTitle = NSAttributedString(string: symbol == nil ? label : "", attributes: [
            .foregroundColor: highlight ? NSColor.black : NSColor.white,
            .font: NSFont.systemFont(ofSize: 13, weight: .medium)
        ])
        button.layer?.backgroundColor = highlight ? NSColor.white.cgColor : NSColor.clear.cgColor
    }

    func update(_ next: State) {
        state = next
        var width: CGFloat = 318
        var primaryWidth: CGFloat = 32
        var message: String
        primary.isHidden = false
        var color = NSColor.systemMint
        switch next {
        case .working(let text):
            message = text
            configure(primary, "暂停操控", symbol: "pause.fill")
        case .paused(let taken):
            message = taken ? "操作冲突，已暂停" : "已暂停"
            color = .systemOrange
            primaryWidth = 68
            configure(primary, "▶ 继续", highlight: true)
            primary.setAccessibilityLabel("继续操控")
        case .awaitingApproval:
            message = "等待会话确认"
            color = .systemOrange
            configure(primary, "暂停操控", symbol: "pause.fill")
        case .direct:
            message = "直接操控中，移动鼠标或按键即停"
            width = 388
            color = .systemOrange
            primary.isHidden = true
        }
        dot.layer?.backgroundColor = color.cgColor
        titleLabel.stringValue = "ActSpace  " + message
        setContentSize(NSSize(width: width, height: 44))
        stopButton.frame = NSRect(x: width - 40, y: 7, width: 32, height: 30)
        primary.frame = NSRect(x: width - primaryWidth - 44, y: 7, width: primaryWidth, height: 30)
        let end = primary.isHidden ? stopButton.frame.minX : primary.frame.minX
        titleLabel.frame = NSRect(x: 41, y: 12, width: end - 44, height: 20)
        if let anchor, let relativeTo { place(above: anchor, relativeTo: relativeTo) }
    }

    // AppKit coordinates. Prefer the margin above the target. For maximized
    // windows keep the strip on screen; reserve its footprint for real controls.
    static func position(_ size: CGSize, target: CGRect, screen: CGRect) -> CGRect {
        let x = min(max(target.midX - size.width / 2, screen.minX), screen.maxX - size.width)
        let y = target.maxY + 8 + size.height <= screen.maxY ? target.maxY + 8 :
            target.minY - 8 - size.height >= screen.minY ? target.minY - 8 - size.height : target.maxY - size.height - 6
        return CGRect(x: x.rounded(), y: max(screen.minY, min(y, screen.maxY - size.height)).rounded(),
                      width: size.width, height: size.height)
    }

    func detach() {
        anchor = nil
        relativeTo = nil
        orderOut(nil)
    }

    func place(above rect: CGRect, relativeTo id: CGWindowID) {
        guard let screen = NSScreen.screens.max(by: { overlap($0.frame, rect) < overlap($1.frame, rect) }),
              screen.frame.intersects(rect) else { orderOut(nil); return }
        anchor = rect
        relativeTo = id
        let bounds = Self.position(frame.size, target: rect, screen: screen.visibleFrame)
        if frame.origin != bounds.origin { setFrameOrigin(bounds.origin) }
        order(.above, relativeTo: Int(id))
    }

    private func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
        let r = a.intersection(b)
        return r.isEmpty ? 0 : r.width * r.height
    }

    @objc private func performPrimary() {
        switch state {
        case .working, .awaitingApproval: onPause()
        case .paused: onResume()
        case .direct: break
        }
    }

    @objc private func stopControl() { onStop() }
}
