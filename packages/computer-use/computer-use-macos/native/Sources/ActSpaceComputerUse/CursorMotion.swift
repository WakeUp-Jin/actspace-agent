import CoreGraphics
import Foundation

extension Geometry {
    // Quartz and AppKit share logical points. Only the vertical origin changes.
    func panelFrame(mainHeight: CGFloat) -> CGRect {
        CGRect(x: x, y: mainHeight - rect.maxY, width: width, height: height)
    }
}

// One trajectory, never a queue. An interrupted glide starts at the currently displayed tip.
struct CursorMotion {
    enum Effect: Equatable {
        case move, click(Int), drag(Bool), scroll(CGVector)
    }

    let origin, target, control: CGPoint
    let start, duration: TimeInterval
    static let segments = 8
    private var dragPoints: [CGPoint] = []
    private(set) var effect: Effect
    let reduced: Bool

    init?(previous: CursorMotion?, step: Step, held: Bool, geometry: Geometry, now: TimeInterval, reduced: Bool) {
        guard let point = step.point, geometry.contains(point) else { return nil }
        let end = CGPoint(x: point.x - geometry.x, y: geometry.rect.maxY - point.y)
        switch step {
        case .key: return nil
        case .move: effect = .move
        case .press(_, _, let count): effect = held ? .drag(true) : .click(count)
        case .drag:
            effect = .drag(held)
            if let previous, previous.effect == .drag(true) {
                dragPoints = [previous.target] + previous.dragPoints.prefix(Self.segments - 1)
            }
        case .scroll(_, let x, let y): effect = .scroll(CGVector(dx: -CGFloat(x), dy: CGFloat(y)))
        }
        // The second click and the wheel event complete an already posted gesture.
        if var prior = previous, prior.target == end, prior.reduced == reduced {
            switch (prior.effect, effect) {
            case (.click(1), .click(2)), (.move, .scroll):
                prior.effect = effect
                self = prior
                return
            default: break
            }
        }
        self.reduced = reduced
        start = now
        target = end
        origin = previous?.position(at: now) ?? end
        let dx = end.x - origin.x, dy = end.y - origin.y
        let distance = hypot(dx, dy)
        let bend = min(0.12, 36 / max(1, distance))
        control = CGPoint(x: min(geometry.width, max(0, origin.x + dx * 0.5 - dy * bend)),
                          y: min(geometry.height, max(0, origin.y + dy * 0.5 + dx * bend)))
        if case .drag = effect { duration = 0 }
        else { duration = reduced || distance < 2 ? 0 : min(0.22, 0.085 + distance / 4600) }
    }

    func position(at time: TimeInterval) -> CGPoint {
        guard duration > 0, time < start + duration else { return target }
        let t = CGFloat(max(0, (time - start) / duration))
        let v = t * t * (3 - 2 * t), u = 1 - v
        func interpolate(_ a: CGFloat, _ b: CGFloat, _ c: CGFloat) -> CGFloat {
            a * u * u + 2 * b * u * v + c * v * v
        }
        return CGPoint(x: interpolate(origin.x, control.x, target.x),
                       y: interpolate(origin.y, control.y, target.y))
    }

    func opacity(at time: TimeInterval) -> Float {
        let age = time - start - duration
        if reduced { return age < 0.72 ? 1 : 0 }
        return Float(min(1, max(0, (0.72 - age) / 0.16)))
    }

    // A glide samples 80 ms. Drag samples use the last eight posts. Both are capped at 72 pt.
    func trail(at time: TimeInterval) -> [CGPoint] {
        guard !reduced, time - start < duration + 0.08, duration > 0 || !dragPoints.isEmpty else { return [] }
        var points = [position(at: time)]
        for index in 0..<(duration > 0 ? Self.segments : dragPoints.count) {
            let p = duration > 0 ? position(at: time - Double(index + 1) * 0.01) : dragPoints[index]
            let last = points[index]
            let dx = p.x - last.x, dy = p.y - last.y
            let ratio = min(1, 9 / max(1, hypot(dx, dy)))
            points.append(CGPoint(x: last.x + dx * ratio, y: last.y + dy * ratio))
        }
        return points
    }
}
