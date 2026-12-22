import AppKit
import CoreGraphics

// Site of the background policy. An occluding application is deliberately irrelevant
// to event delivery. Another eligible window of the same process is not.
extension WindowIdentity {
    func checkBackground(front: pid_t?, active: Bool, windows: [Window], expected: Geometry?,
                         isBadge: (Window, Window) -> Bool = { _, _ in false }) throws -> Geometry {
        guard let target = windows.first(where: { $0.id == id }) else { throw Failure.unavailable }
        guard target.pid == pid else { throw Failure.lost }
        guard let front, front > 0, pid > 0, id != 0 else { throw Failure.unavailable }
        guard !active, front != pid else { throw Failure.inUse }
        guard target.layer == 0, target.alpha > 0 else { throw Failure.unavailable }
        let geometry = try Geometry(target.rect)
        guard expected == nil || geometry == expected else { throw Failure.moved }
        for other in windows where other.pid == pid && other.id != id {
            // Include transparent siblings: a key window need not be opaque.
            guard isBadge(other, target) else { throw Failure.unavailable }
        }
        return geometry
    }

    // The background cursor must never float over the user's work. Fail closed even
    // for a partial intersection, including a window that ignores mouse events.
    func canShowFeedback(windows: [Window], geometry: Geometry, panel: CGWindowID?,
                         isDockSurface: (Window) -> Bool = { _ in false },
                         isBadge: (Window, Window) -> Bool = { _, _ in false }) -> Bool {
        guard let target = windows.first(where: { $0.id == id }), target.pid == pid,
              target.layer == 0, target.rect == geometry.rect, target.alpha > 0 else { return false }
        var seenPanel = false
        var dockSurface: Window?
        for window in windows {
            if window.id == id {
                guard panel == nil || seenPanel else { return false }
                return dockSurface.map(isDockSurface) ?? true
            }
            if window.id == panel && window.pid == getpid() {
                guard window.layer == 0, window.rect == target.rect else { return false }
                seenPanel = true
                continue
            }
            if !seenPanel, window.pid == pid, isBadge(window, target) { continue }
            guard window.alpha > 0, window.rect.intersects(geometry.rect) else { continue }
            // The Dock can publish a display-sized surface even when the target is
            // visible. It must remain above our normal-level panel, never behind it.
            guard !seenPanel, dockSurface == nil, window.pid != pid,
                  window.layer == CGWindowLevelForKey(.dockWindow),
                  window.alpha == 1, window.rect.contains(target.rect)
            else { return false }
            dockSurface = window
        }
        return false
    }

    // Only for presentation, never to authorize or route an event. The caller has
    // already ruled out every other overlapping surface, including click-through ones.
    func visibleThroughDock(frame: CGRect, panel: CGWindowID?,
                            query: (CGPoint, CGWindowID) -> CGWindowID?) -> Bool {
        for x in [0.1, 0.5, 0.9] {
            for y in [0.1, 0.5, 0.9] {
                let point = CGPoint(x: frame.minX + x * frame.width, y: frame.minY + y * frame.height)
                guard let top = query(point, 0), top != 0 else { return false }
                if top == id { continue }
                guard top == panel, query(point, top) == id else { return false }
            }
        }
        return true
    }
}

// An input field must be deliberately focused again after a pause or an ambiguous
// action. Hardware activity in an unrelated application never grants or revokes this.
@MainActor
final class BackgroundFocus {
    private var reserved: CGRect?
    private var evidence: (geometry: Geometry, expires: ContinuousClock.Instant)?
    private let now: () -> ContinuousClock.Instant

    init(now: @escaping () -> ContinuousClock.Instant = { .now }) { self.now = now }

    func reset() {
        evidence = nil
        reserved = nil
    }

    func excludeControl(_ rect: CGRect?) { reserved = rect }

    func checkPoint(_ point: CGPoint) throws {
        if reserved?.contains(point) == true { throw Failure.unavailable }
    }

    func willSend(_ action: Input) {
        if action.action != "type" && action.action != "key" { reset() }
    }

    func didSend(_ action: Input, in geometry: Geometry) {
        guard action.action == "click", (action.button ?? "left") == "left",
              (action.count ?? 1) == 1, let x = action.x, let y = action.y,
              geometry.contains(CGPoint(x: x, y: y)), y >= geometry.y + 32 else { return }
        evidence = (geometry, now().advanced(by: .seconds(180)))
    }

    func requireClick(in geometry: Geometry) throws {
        guard let evidence, geometry == evidence.geometry, now() < evidence.expires else {
            reset()
            throw Failure.unavailable
        }
    }
}
