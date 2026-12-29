import AppKit

@MainActor
private func glass(_ frame: CGRect, radius: CGFloat) -> NSVisualEffectView {
    let view = NSVisualEffectView(frame: frame)
    view.material = .popover
    view.blendingMode = .behindWindow
    view.state = .active
    view.wantsLayer = true
    view.layer?.cornerRadius = radius
    view.layer?.cornerCurve = .continuous
    view.layer?.masksToBounds = true
    view.layer?.borderWidth = 0.7
    view.layer?.borderColor = NSColor.white.withAlphaComponent(0.26).cgColor
    return view
}

@MainActor
private func paragraph(_ text: String, width: CGFloat, size: CGFloat, bold: Bool) -> NSTextField {
    let label = NSTextField(wrappingLabelWithString: text)
    let style = NSMutableParagraphStyle()
    style.lineSpacing = 3
    label.attributedStringValue = NSAttributedString(string: text, attributes: [
        .font: NSFont.systemFont(ofSize: size, weight: bold ? .semibold : .medium),
        .foregroundColor: bold ? NSColor.labelColor : NSColor.secondaryLabelColor, .paragraphStyle: style,
    ])
    label.preferredMaxLayoutWidth = width
    label.frame.size = CGSize(width: width, height: ceil(label.intrinsicContentSize.height) + 2)
    return label
}

@MainActor
func revealFeedback(_ view: NSView) {
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
    view.alphaValue = 0
    NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.16
        view.animator().alphaValue = 1
    }
}

/// The tail points at the virtual cursor. Lay out the full text before revealing any glyphs.
@MainActor
final class SpeechBubble: NSView {
    private var reveal: Task<Void, Never>?

    init(text: String, tip: CGPoint, area: CGRect) throws {
        let safe = area.insetBy(dx: 9, dy: 9)
        guard safe.width >= 100, area.contains(tip) else { throw Failure.occluded }
        let font = NSFont.systemFont(ofSize: 14, weight: .medium)
        let width = min(244, safe.width, ceil((text as NSString).size(withAttributes: [.font: font]).width) + 34)
        let label = paragraph(text, width: width - 28, size: 14, bold: false)
        let height = label.frame.height + 18
        let right = tip.x + width + 20 <= safe.maxX
        let left = !right && tip.x - width - 20 >= safe.minX
        let above = tip.y + height + 20 <= safe.maxY
        let x = right ? tip.x + 20 : left ? tip.x - width - 20 : tip.x - width / 2
        let y = right || left ? tip.y - height / 2 : above ? tip.y + 20 : tip.y - height - 20
        let body = safe.fitting(CGRect(x: x, y: y, width: width, height: height))
        guard safe.contains(body), !body.insetBy(dx: -8, dy: -8).contains(tip) else { throw Failure.occluded }
        super.init(frame: body.insetBy(dx: -8, dy: -8))
        wantsLayer = true
        layer?.shadowOpacity = 0.21
        layer?.shadowRadius = 8
        layer?.shadowOffset = CGSize(width: 0, height: -3)
        let pane = glass(CGRect(x: 8, y: 8, width: width, height: height), radius: 15)
        label.frame.origin = CGPoint(x: 14, y: 8)
        pane.addSubview(label)
        addSubview(pane)
        let tail = CAShapeLayer()
        let path = CGMutablePath()
        if right || left {
            let b = right ? CGFloat(9) : width + 7
            let c = max(23, min(height - 7, tip.y - frame.minY))
            path.move(to: CGPoint(x: b, y: c - 7))
            path.addLine(to: CGPoint(x: right ? 0 : width + 16, y: c))
            path.addLine(to: CGPoint(x: b, y: c + 7))
        } else {
            let b = above ? CGFloat(9) : height + 7
            let c = max(23, min(width - 7, tip.x - frame.minX))
            path.move(to: CGPoint(x: c - 7, y: b))
            path.addLine(to: CGPoint(x: c, y: above ? 0 : height + 16))
            path.addLine(to: CGPoint(x: c + 7, y: b))
        }
        tail.path = path
        tail.fillColor = NSColor.windowBackgroundColor.cgColor
        layer?.addSublayer(tail)
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let full = label.attributedStringValue
        label.stringValue = ""
        reveal = Task { [weak label] in
            var length = 0
            for char in text {
                guard !Task.isCancelled, let label else { return }
                length += String(char).utf16.count
                label.attributedStringValue = full.attributedSubstring(from: NSRange(location: 0, length: length))
                try? await Task.sleep(for: .milliseconds(22))
            }
        }
    }

    required init?(coder: NSCoder) { nil }
    deinit { reveal?.cancel() }
}

private final class CardButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Only the card has a hit surface. It cannot become key or approve an input.
@MainActor
final class AnswerPanel: NSPanel {
    var copyDestination: NSPasteboard?
    private let answer: String
    private let copyAction = CardButton()
    var dismiss: () -> Void = {}
    var showHint: () -> Void = {}
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(text: String, question: String?, area: CGRect, obstacles: [CGRect]) throws {
        let safe = area.insetBy(dx: 15, dy: 15)
        let width = min(292, safe.width)
        guard width >= 210 else { throw Failure.occluded }
        answer = text
        let lines = text.split(separator: "\n").map(String.init)
        var rows: [(NSTextField, String?)] = []
        var height: CGFloat = 48
        for (i, line) in lines.enumerated() {
            let numbered = i > 0 && line.range(of: #"^[1-6][.、)]"#, options: .regularExpression) != nil
            let content = numbered ? String(line.dropFirst(2)).trimmingCharacters(in: .whitespaces) : line
            let row = paragraph(content, width: width - (numbered ? 61 : 34), size: i == 0 ? 17 : 13, bold: i == 0)
            rows.append((row, numbered ? String(line.prefix(1)) : nil))
            height += max(19, row.frame.height) + 9
        }
        height += question == nil ? 7 : 46
        guard height <= safe.height else { throw Failure.occluded }
        let frames = [safe.maxX - width, safe.minX].flatMap { x in
            [safe.midY - height / 2, safe.maxY - height, safe.minY].map { y in
                CGRect(x: x, y: y, width: width, height: height)
            }
        }
        func overlap(_ frame: CGRect) -> CGFloat {
            obstacles.reduce(CGFloat.zero) { sum, rect in
                let part = rect.intersection(frame)
                return sum + (part.isNull ? 0 : part.width * part.height)
            }
        }
        let frame = frames.min { overlap($0) < overlap($1) }!
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        isExcludedFromWindowsMenu = true
        sharingType = .none
        collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        animationBehavior = .none
        level = .normal
        let pane = glass(CGRect(origin: .zero, size: frame.size), radius: 18)
        contentView = pane
        let brand = NSTextField(labelWithString: "ActSpace")
        brand.font = .systemFont(ofSize: 13, weight: .semibold)
        brand.frame = CGRect(x: 44, y: height - 34, width: 106, height: 20)
        pane.addSubview(brand)
        let icon = NSImageView(frame: CGRect(x: 17, y: height - 34, width: 21, height: 21))
        icon.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
        icon.contentTintColor = .systemPurple
        pane.addSubview(icon)
        func button(_ button: CardButton, x: CGFloat, symbol: String, name: String, action: Selector) {
            button.frame = CGRect(x: x, y: height - 38, width: 27, height: 27)
            button.title = ""
            button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
            button.toolTip = name
            button.isBordered = false
            button.contentTintColor = .secondaryLabelColor
            button.target = self
            button.action = action
            pane.addSubview(button)
        }
        button(copyAction, x: width - 76, symbol: "doc.on.doc", name: "复制回答", action: #selector(copyAnswer))
        button(CardButton(), x: width - 43, symbol: "xmark", name: "关闭回答", action: #selector(closeAnswer))
        var top = height - 47
        for (row, number) in rows {
            if let number {
                let badge = NSTextField(labelWithString: number)
                badge.font = .systemFont(ofSize: 12, weight: .semibold)
                badge.textColor = NSColor(srgbRed: 0.38, green: 0.20, blue: 0.68, alpha: 1)
                badge.alignment = .center
                badge.frame = CGRect(x: 17, y: top - 19, width: 19, height: 19)
                badge.wantsLayer = true
                badge.layer?.backgroundColor = NSColor(srgbRed: 0.92, green: 0.87, blue: 1, alpha: 1).cgColor
                badge.layer?.cornerRadius = 9.5
                pane.addSubview(badge)
            }
            row.frame.origin = CGPoint(x: number == nil ? 17 : 44, y: top - row.frame.height)
            pane.addSubview(row)
            top -= max(19, row.frame.height) + 9
        }
        if let question {
            let line = NSBox(frame: CGRect(x: 17, y: 43, width: width - 34, height: 1))
            line.boxType = .separator
            pane.addSubview(line)
            let hint = CardButton(frame: CGRect(x: 15, y: 6, width: width - 30, height: 32))
            hint.title = question
            hint.alignment = .left
            hint.font = .systemFont(ofSize: 13, weight: .medium)
            hint.image = NSImage(systemSymbolName: "arrow.right", accessibilityDescription: nil)
            hint.imagePosition = .imageTrailing
            hint.isBordered = false
            hint.contentTintColor = .systemPurple
            hint.target = self
            hint.action = #selector(pointOut)
            pane.addSubview(hint)
        }
        setFrame(frame, display: false)
    }

    @objc private func copyAnswer() {
        let pasteboard = copyDestination ?? .general
        pasteboard.clearContents()
        pasteboard.setString(answer, forType: .string)
        copyAction.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: "已复制")
    }
    @objc private func closeAnswer() { dismiss() }
    @objc private func pointOut() { showHint() }
}
