import QuartzCore

// Layer coordinates match an unflipped AppKit view. The pointer's local origin is its tip.
@MainActor
final class CursorCanvas {
    let root = CALayer()
    let pointer = CAShapeLayer()
    let rings = [CAShapeLayer(), CAShapeLayer()]
    let wheel = CAShapeLayer()
    private let trail = CAGradientLayer()
    private let stroke = CAShapeLayer()
    private let outline = CALayer()
    static let fadeOutDuration: TimeInterval = 0.15

    private static func lavender(_ alpha: CGFloat) -> CGColor {
        CGColor(srgbRed: 179/255, green: 148/255, blue: 245/255, alpha: alpha)
    }

    init(size: CGSize, scale: CGFloat) {
        root.frame = CGRect(origin: .zero, size: size)
        root.masksToBounds = true
        // Both purple accents from the desktop palette. The target may use either theme.
        let violet = CGColor(srgbRed: 120/255, green: 73/255, blue: 209/255, alpha: 1)
        let white = CGColor(gray: 1, alpha: 1)
        trail.colors = [violet, Self.lavender(0.75), Self.lavender(0)]
        trail.locations = [0, 0.44, 1]
        trail.anchorPoint = .zero
        trail.mask = stroke
        stroke.fillColor = nil
        stroke.strokeColor = white
        stroke.lineWidth = 2.4
        stroke.lineJoin = .round
        stroke.lineCap = .round
        stroke.contentsScale = scale
        root.addSublayer(trail)
        for layer in rings + [wheel, pointer] {
            root.addSublayer(layer)
            layer.contentsScale = scale
            layer.fillColor = nil
            layer.strokeColor = violet
            layer.lineWidth = 2
            layer.lineJoin = .round
            layer.lineCap = .round
        }
        for ring in rings {
            ring.shadowOpacity = 0.6
            ring.shadowColor = white
            ring.shadowRadius = 0.7
            ring.shadowOffset = .zero
        }
        let plane = CGMutablePath()
        plane.move(to: .zero)
        plane.addLine(to: CGPoint(x: 18.85, y: -9.14))
        plane.addQuadCurve(to: CGPoint(x: 18.6, y: -11.32), control: CGPoint(x: 21.45, y: -10.42))
        plane.addLine(to: CGPoint(x: 12.4, y: -13.16))
        plane.addQuadCurve(to: CGPoint(x: 10.6, y: -14.43), control: CGPoint(x: 11.2, y: -13.5))
        plane.addLine(to: CGPoint(x: 6.95, y: -20.2))
        plane.addQuadCurve(to: CGPoint(x: 4.67, y: -19.75), control: CGPoint(x: 5.35, y: -22.6))
        plane.closeSubpath()
        pointer.path = plane
        pointer.fillColor = violet
        pointer.strokeColor = white
        pointer.lineWidth = 1.65
        pointer.shadowPath = plane
        pointer.shadowColor = CGColor(srgbRed: 30/255, green: 18/255, blue: 58/255, alpha: 1)
        pointer.shadowOpacity = 0.3
        pointer.shadowRadius = 1.65
        pointer.shadowOffset = CGSize(width: 0, height: -1.3)
        let chevron = CGMutablePath()
        chevron.addLines(between: [CGPoint(x: -3, y: 4), .zero, CGPoint(x: -3, y: -4)])
        wheel.path = chevron
        wheel.lineWidth = 2.5
        wheel.shadowOpacity = 1
        wheel.shadowColor = white
        wheel.shadowRadius = 1.5
        wheel.shadowOffset = .zero
    }

    // Static inward bands avoid blurring a window-sized texture or drawing on every cursor tick.
    func installOutline(squareCorners: Bool) {
        let bounds = root.bounds
        let shortSide = min(bounds.width, bounds.height)
        guard shortSide >= 16, outline.superlayer == nil else { return }
        let radius: CGFloat = squareCorners ? 0 : min(14, shortSide / 2)
        outline.name = "windowOutline"
        outline.frame = bounds
        outline.contentsScale = pointer.contentsScale
        outline.cornerRadius = radius
        outline.borderWidth = 1.5
        let outlineColor = CGColor(srgbRed: 151/255, green: 104/255, blue: 239/255, alpha: 0.82)
        outline.borderColor = outlineColor
        for (i, alpha) in [0.20, 0.14, 0.09, 0.06, 0.03, 0.01].enumerated() {
            let inset = outline.borderWidth + CGFloat(i)
            let band = CALayer()
            band.frame = bounds.insetBy(dx: inset, dy: inset)
            band.contentsScale = outline.contentsScale
            band.cornerRadius = max(0, radius - inset)
            band.borderWidth = 1
            band.borderColor = outlineColor.copy(alpha: alpha)
            outline.addSublayer(band)
        }
        root.insertSublayer(outline, at: 0)
    }

    func fadeOutline(entering: Bool, reduced: Bool) {
        guard outline.superlayer != nil else { return }
        let opacity: Float = entering ? 1 : 0
        let start: Float = entering ? 0 : (outline.presentation()?.opacity ?? outline.opacity)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if !entering {
            for layer in root.sublayers ?? [] where layer !== outline { layer.isHidden = true }
        }
        outline.opacity = opacity
        if reduced {
            outline.removeAnimation(forKey: "opacity")
        } else {
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = start
            fade.toValue = opacity
            fade.duration = entering ? 0.2 : Self.fadeOutDuration
            fade.timingFunction = CAMediaTimingFunction(name: entering ? .easeOut : .easeIn)
            outline.add(fade, forKey: "opacity")
        }
        CATransaction.commit()
    }

    // All work is bounded by the fixed layer count. No geometry query or input on a display tick.
    func draw(_ motion: CursorMotion, at time: TimeInterval, persistent: Bool = false) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        root.opacity = persistent ? 1 : motion.opacity(at: time)
        let point = motion.position(at: time)
        let age = time - motion.start - motion.duration
        drawTrail(motion.trail(at: time), age: age)
        for ring in rings { ring.isHidden = true }
        wheel.isHidden = true
        var scale: CGFloat = 1
        switch motion.effect {
        case .click(let count) where age >= 0:
            for index in 0..<min(rings.count, count) {
                let phase = age - Double(index) * 0.12
                guard phase >= 0, phase < 0.32 else { continue }
                let t = motion.reduced ? 0.5 : phase / 0.32
                ripple(index, at: point, radius: 4 + 22 * t, opacity: 1 - t)
                if !motion.reduced, phase < 0.12 { scale = 1 - 0.18 * sin(.pi * phase / 0.12) }
            }
        case .drag(true):
            scale = 0.84
            ripple(0, at: point, radius: 6, opacity: 0.78)
        case .drag(false) where !motion.reduced && age < 0.12:
            scale = 0.84 + 0.16 * age / 0.12
        case .scroll(let delta) where age >= 0 && age < 0.38:
            let angle: CGFloat = atan2(delta.dy, delta.dx)
            let distance = motion.reduced ? 20 : CGFloat(11 + 18 * age / 0.38)
            let inset: CGFloat = point.x > root.bounds.width - 24 ? 10 : -10
            let offset: CGFloat = abs(delta.dy) > abs(delta.dx) ? inset : 0
            let dx: CGFloat = distance * cos(angle)
            let dy: CGFloat = distance * sin(angle)
            wheel.position = CGPoint(x: point.x + dx + offset, y: point.y + dy)
            wheel.setAffineTransform(CGAffineTransform(rotationAngle: angle))
            wheel.opacity = Float(min(1, (0.38 - age) / 0.14))
            wheel.isHidden = false
        default: break
        }
        pointer.position = point
        // Point into the corner instead of clipping the entire arrow at right/bottom targets.
        pointer.setAffineTransform(CGAffineTransform(scaleX: point.x > root.bounds.width - 24 ? -scale : scale,
                                                    y: point.y < 24 ? -scale : scale))
    }

    // A single continuous stroke avoids overlapping end caps. Keep its mask smaller than 80×80 pt.
    private func drawTrail(_ points: [CGPoint], age: TimeInterval) {
        guard let tip = points.first, let end = points.last, tip != end else {
            trail.isHidden = true
            return
        }
        let path = CGMutablePath()
        path.addLines(between: points)
        let box = path.boundingBox.insetBy(dx: -3, dy: -3)
        trail.isHidden = false
        trail.frame = box
        stroke.bounds = box
        stroke.position = CGPoint(x: box.width / 2, y: box.height / 2)
        stroke.path = path
        func unit(_ p: CGPoint) -> CGPoint {
            CGPoint(x: (p.x - box.minX) / box.width, y: (p.y - box.minY) / box.height)
        }
        trail.startPoint = unit(tip)
        trail.endPoint = unit(end)
        trail.opacity = Float(min(1, max(0, 1 - age / 0.08)))
    }

    private func ripple(_ index: Int, at point: CGPoint, radius: CGFloat, opacity: CGFloat) {
        let ring = rings[index]
        ring.isHidden = false
        ring.position = point
        ring.path = CGPath(ellipseIn: CGRect(x: -radius, y: -radius, width: 2 * radius, height: 2 * radius),
                           transform: nil)
        ring.opacity = Float(opacity)
    }
}
