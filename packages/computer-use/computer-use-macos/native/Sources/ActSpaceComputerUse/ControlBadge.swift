import AppKit

/// Non-interactive local feedback. Never put keystrokes, window titles or
/// unlabelled model output on top of another application's UI.
@MainActor
final class ControlBadge: NSView {
    nonisolated static func fits(_ area: CGRect) -> Bool {
        area.width >= 44 && area.height >= 36
    }

    var compactBar = false
    private let icon = NSImageView()
    private let label = NSTextField(wrappingLabelWithString: "")
    private var area = CGRect.zero
    private var message: String?
    private var expiry: Timer?

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.backgroundColor = NSColor(srgbRed: 0.17, green: 0.115, blue: 0.29, alpha: 0.96).cgColor
        layer?.cornerRadius = 13
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.white.withAlphaComponent(0.32).cgColor
        icon.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: "ActSpace 正在操控")
        icon.contentTintColor = .white
        label.textColor = .white
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.maximumNumberOfLines = 4
        label.lineBreakMode = .byTruncatingTail
        label.isSelectable = false
        addSubview(icon)
        addSubview(label)
    }

    required init?(coder: NSCoder) { nil }

    func place(in rect: CGRect) {
        if area == rect { return }
        area = rect
        arrange()
    }

    func show(_ text: String?, seconds: TimeInterval = 4) {
        expiry?.invalidate()
        expiry = nil
        message = text
        arrange()
        guard text != nil else { return }
        expiry = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.show(nil) }
        }
    }

    private func arrange() {
        isHidden = !Self.fits(area) || (compactBar && message == nil)
        guard !isHidden else { return }
        var size = CGSize(width: 32, height: 26)
        label.isHidden = true
        if let message, area.width >= 160 {
            label.stringValue = "ActSpace · " + message
            let width = min(280, area.width - 56, ceil(label.intrinsicContentSize.width) + 4)
            let measured = label.cell?.cellSize(forBounds: CGRect(x: 0, y: 0, width: width, height: 100)) ?? .zero
            let height = min(72, ceil(measured.height))
            if height + 24 <= area.height {
                label.isHidden = false
                label.frame = CGRect(x: 32, y: 6, width: width, height: height)
                size = CGSize(width: width + 44, height: height + 12)
            }
        }
        // Leave the window controls and any system sharing indicator alone.
        let inset: CGFloat = area.width >= size.width + 104 ? 92 : 6
        frame = CGRect(x: area.minX + inset, y: area.maxY - size.height - 5,
                       width: size.width, height: size.height)
        icon.frame = CGRect(x: 7, y: size.height - 21, width: 18, height: 16)
    }
}
