import AppKit
import QuartzCore

/// Coordinates have already been mapped from screenshot pixels to Quartz points by the Host.
struct OverlayFeedback: Decodable {
    let action: String
    var text: String?
    var x, y: CGFloat?
    var marks: [Mark]?

    struct Mark: Decodable {
        let kind: String
        let x, y: CGFloat
        var x2, y2: CGFloat?
        var number: Int?
        var label: String?
    }

    func validate() throws {
        let values = marks ?? []
        guard values.count <= 6, values.filter({ $0.kind == "hint" }).count <= 1 else { throw Failure.invalid }
        switch action {
        case "say":
            guard marks == nil, (x == nil) == (y == nil), let text, Self.plain(text, 80) else { throw Failure.invalid }
        case "answer":
            guard x == nil, y == nil, let text, Self.plain(text, 500, multiline: true) else { throw Failure.invalid }
        case "draw":
            guard x == nil, y == nil, text == nil, marks != nil else { throw Failure.invalid }
        default: throw Failure.invalid
        }
        for mark in values {
            if let number = mark.number, !(1...6).contains(number) { throw Failure.invalid }
            if let label = mark.label, !Self.plain(label, 24) { throw Failure.invalid }
            switch mark.kind {
            case "step", "label":
                guard mark.x2 == nil, mark.y2 == nil, mark.kind == "step" ? mark.number != nil : mark.label != nil
                else { throw Failure.invalid }
            case "box", "circle", "hint", "arrow":
                guard let x2 = mark.x2, let y2 = mark.y2, x2 != mark.x || y2 != mark.y else { throw Failure.invalid }
                if mark.kind != "arrow" && (x2 == mark.x || y2 == mark.y) { throw Failure.invalid }
                if mark.kind == "hint" && (action != "answer" || mark.number != nil || mark.label == nil) { throw Failure.invalid }
            default: throw Failure.invalid
            }
        }
    }

    private static func plain(_ text: String, _ limit: Int, multiline: Bool = false) -> Bool {
        let single = multiline ? text.replacingOccurrences(of: "\n", with: " ") : text
        return !single.isEmpty && single.utf16.count <= limit && single == localLabel(single, limit: limit)
            && !["http://", "https://", "www.", "actspace:"].contains(where: text.lowercased().contains)
    }
}

extension CGRect {
    func fitting(_ rect: CGRect) -> CGRect {
        CGRect(x: min(max(minX, rect.minX), maxX - rect.width),
               y: min(max(minY, rect.minY), maxY - rect.height), width: rect.width, height: rect.height)
    }
}

/// Strokes, badges and their shadow share a single clip. No marks are drawn into the target app.
@MainActor
final class AnnotationLayer {
    let root = CALayer()
    private(set) var obstacles: [CGRect] = []
    private let area: CGRect
    private let scale: CGFloat
    private let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    private let purple = NSColor(srgbRed: 0.73, green: 0.54, blue: 1, alpha: 1)

    init(area: CGRect, scale: CGFloat) {
        self.area = area
        self.scale = scale
        root.frame = area
        root.bounds = area
        root.masksToBounds = true
    }

    func add(_ mark: OverlayFeedback.Mark, start: CGPoint, end: CGPoint) throws {
        guard area.contains(start), area.contains(end) else { throw Failure.occluded }
        let rect = CGRect(x: min(start.x, end.x), y: min(start.y, end.y),
                          width: abs(end.x - start.x), height: abs(end.y - start.y))
        if mark.kind == "hint" { return }
        let path = CGMutablePath()
        switch mark.kind {
        case "box":
            let radius = min(8, rect.width / 2, rect.height / 2)
            path.addRoundedRect(in: rect, cornerWidth: radius, cornerHeight: radius)
        case "circle":
            // An extra, slightly inset end stroke gives the oval a hand-drawn finish.
            let transform = CGAffineTransform(translationX: rect.midX, y: rect.midY)
                .scaledBy(x: rect.width / 2, y: rect.height / 2)
            path.addArc(center: .zero, radius: 1, startAngle: 0.37, endAngle: 0.37 + 2 * .pi,
                        clockwise: false, transform: transform)
            path.addQuadCurve(to: CGPoint(x: 0.62, y: 0.66).applying(transform),
                              control: CGPoint(x: 0.84, y: 0.57).applying(transform))
        case "arrow":
            let dx = end.x - start.x, dy = end.y - start.y
            let control = area.fitting(CGRect(x: rect.midX - dy * 0.2, y: rect.midY + dx * 0.2, width: 0, height: 0)).origin
            path.move(to: start)
            path.addQuadCurve(to: end, control: control)
            let angle = atan2(end.y - control.y, end.x - control.x)
            let length = min(13, hypot(dx, dy) / 2)
            for a in [angle + 0.52, angle - 0.52] {
                path.move(to: end)
                path.addLine(to: CGPoint(x: end.x - length * cos(a), y: end.y - length * sin(a)))
            }
        default: break
        }
        if !path.isEmpty {
            let stroke = CAShapeLayer()
            stroke.path = path
            stroke.fillColor = nil
            stroke.strokeColor = purple.cgColor
            stroke.lineWidth = 2.8
            stroke.lineCap = .round
            stroke.lineJoin = .round
            stroke.shadowColor = NSColor.black.cgColor
            stroke.shadowRadius = 2
            stroke.shadowOpacity = 0.32
            stroke.shadowOffset = .zero
            root.addSublayer(stroke)
            obstacles.append(path.boundingBoxOfPath.insetBy(dx: -5, dy: -5))
            if !reduced {
                let pen = CABasicAnimation(keyPath: "strokeEnd")
                pen.fromValue = 0
                pen.toValue = 1
                pen.duration = 0.42
                pen.timingFunction = CAMediaTimingFunction(name: .easeOut)
                stroke.add(pen, forKey: "ink")
            }
        }
        if let number = mark.number {
            let x = rect.isEmpty ? start.x : rect.minX - 18
            try tag(String(number), center: CGPoint(x: x, y: rect.midY), badge: true)
        }
        if let label = mark.label {
            try tag(label, center: CGPoint(x: rect.midX, y: rect.maxY + (rect.isEmpty && mark.number == nil ? 0 : 20)), badge: false)
        }
    }

    private func tag(_ text: String, center: CGPoint, badge: Bool) throws {
        let font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        let width = badge ? 23 : ceil((text as NSString).size(withAttributes: [.font: font]).width) + 18
        guard area.width >= width, area.height >= 23 else { throw Failure.occluded }
        let pill = CALayer()
        pill.frame = area.fitting(CGRect(x: center.x - width / 2, y: center.y - 11.5, width: width, height: 23))
        pill.cornerRadius = 11.5
        pill.backgroundColor = (badge ? purple : NSColor(srgbRed: 0.21, green: 0.12, blue: 0.35, alpha: 0.96)).cgColor
        let title = CATextLayer()
        title.string = NSAttributedString(string: text, attributes: [.font: font,
            .foregroundColor: badge ? NSColor(srgbRed: 0.14, green: 0.06, blue: 0.26, alpha: 1) : NSColor.white])
        title.alignmentMode = .center
        title.contentsScale = scale
        title.frame = CGRect(x: 0, y: 2, width: width, height: 17)
        pill.addSublayer(title)
        root.addSublayer(pill)
        obstacles.append(pill.frame)
    }
}
