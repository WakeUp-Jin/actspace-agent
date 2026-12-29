import AppKit
import CoreGraphics

// Site of the background policy. An occluding application is deliberately irrelevant
// to event delivery. Another eligible window of the same process is not.
extension WindowIdentity {
    func checkBackground(windows: [Window], expected: Geometry?,
                         isBadge: (Window, Window) -> Bool = { _, _ in false }) throws -> Geometry {
        guard let target = windows.first(where: { $0.id == id }) else { throw Failure.unavailable }
        guard target.pid == pid else { throw Failure.lost }
        guard pid > 0, id != 0 else { throw Failure.unavailable }
        guard target.layer == 0, target.alpha > 0 else { throw Failure.unavailable }
        let geometry = try Geometry(target.rect)
        guard expected == nil || geometry == expected else { throw Failure.moved }
        for other in windows where other.pid == pid && other.id != id {
            // Include transparent siblings: a key window need not be opaque.
            guard isBadge(other, target) else { throw Failure.unavailable }
        }
        return geometry
    }

    // WindowServer clips a normal-level panel behind other apps. Verify its order
    // and keep a free rectangle for the badge. Never authorize input via this result.
    func feedbackArea(windows: [Window], geometry: Geometry, panel: CGWindowID?,
                      screens: [CGRect], preferred: CGRect? = nil, isDockSurface: (Window, CGRect) -> Bool,
                      isBadge: (Window, Window) -> Bool) -> CGRect? {
        guard let target = windows.first(where: { $0.id == id }), target.pid == pid,
              target.layer == 0, target.rect == geometry.rect, target.alpha > 0 else { return nil }
        var regions = screens.map { target.rect.intersection($0) }.filter { !$0.isEmpty }
        var seenPanel = false
        var dock: Window?
        for window in windows {
            if window.id == id {
                // A thin exposed strip during an ordering animation cannot
                // display the tip and badge. Prefer a usable smaller region.
                guard panel == nil || seenPanel else { return nil }
                let available = regions.filter(ControlBadge.fits)
                let candidates = preferred.map { bounds in available.filter { $0.contains(bounds) } } ?? []
                guard let area = (candidates.isEmpty ? available : candidates).max(by: { $0.area < $1.area }) else { return nil }
                if let dock, !isDockSurface(dock, area) { return nil }
                return area
            }
            if window.id == panel && window.pid == getpid() {
                guard window.layer == 0, window.rect == target.rect else { return nil }
                seenPanel = true
                continue
            }
            if !seenPanel, window.pid == pid, isBadge(window, target) { continue }
            guard window.alpha > 0, window.rect.intersects(geometry.rect) else { continue }
            guard !seenPanel, window.pid != pid else { return nil }
            if window.layer == CGWindowLevelForKey(.dockWindow) {
                guard window.alpha == 1, window.rect.contains(target.rect), dock == nil else { return nil }
                dock = window
                continue
            }
            // Bound fragmentation even with many interleaved windows. Discarding
            // smaller pieces can only make the visibility decision more conservative.
            regions = regions.flatMap { $0.subtractingCover(window.rect, preserving: preferred) }
            if regions.count > 32 { regions = Array(regions.sorted { $0.area > $1.area }.prefix(32)) }
            if regions.isEmpty { return nil }
        }
        return nil
    }

    // Only for presentation, never to authorize or route an event. The caller has
    // already ruled out every other overlapping surface, including click-through ones.
    func visibleThroughDock(frame: CGRect, panel: CGWindowID?, card: CGWindowID? = nil,
                            query: (CGPoint, CGWindowID) -> CGWindowID?) -> Bool {
        for x in [0.1, 0.5, 0.9] {
            for y in [0.1, 0.5, 0.9] {
                let point = CGPoint(x: frame.minX + x * frame.width, y: frame.minY + y * frame.height)
                guard var top = query(point, 0), top != 0 else { return false }
                // The card is hit-testable, unlike the cursor. Only skip our exact
                // current card and still require the selected window underneath.
                if top == card {
                    guard let below = query(point, top), below != 0 else { return false }
                    top = below
                }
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
        guard let evidence, now() < evidence.expires else {
            reset()
            throw Failure.focusRequired
        }
        guard geometry == evidence.geometry else {
            reset()
            throw Failure.unavailable
        }
    }
}

private extension CGRect {
    var area: CGFloat { width * height }

    func subtractingCover(_ cover: CGRect, preserving preferred: CGRect? = nil) -> [CGRect] {
        let cut = intersection(cover)
        guard !cut.isEmpty else { return [self] }
        // A small floating palette beside the marks must not cut their bounding box
        // into two unusable strips. Keep the requested side intact when possible.
        if let p = preferred, p.minY < cut.maxY, p.maxY > cut.minY,
           p.maxX <= cut.minX || p.minX >= cut.maxX {
            return [
                CGRect(x: minX, y: minY, width: cut.minX - minX, height: height),
                CGRect(x: cut.maxX, y: minY, width: maxX - cut.maxX, height: height),
                CGRect(x: cut.minX, y: minY, width: cut.width, height: cut.minY - minY),
                CGRect(x: cut.minX, y: cut.maxY, width: cut.width, height: maxY - cut.maxY),
            ].filter { !$0.isEmpty }
        }
        return [
            CGRect(x: minX, y: minY, width: width, height: cut.minY - minY),
            CGRect(x: minX, y: cut.maxY, width: width, height: maxY - cut.maxY),
            CGRect(x: minX, y: cut.minY, width: cut.minX - minX, height: cut.height),
            CGRect(x: cut.maxX, y: cut.minY, width: maxX - cut.maxX, height: cut.height),
        ].filter { !$0.isEmpty }
    }
}
