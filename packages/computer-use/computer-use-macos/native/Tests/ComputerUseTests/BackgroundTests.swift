import AppKit
import Foundation
import Testing
@testable import ActSpaceComputerUse

struct BackgroundTests {
    let identity = WindowIdentity(id: 18, pid: 19)
    let rect = CGRect(x: -800, y: -100, width: 600, height: 500)
    var target: Window { Window(id: 18, pid: 19, layer: 0, rect: rect, alpha: 1) }
    var other: Window { Window(id: 22, pid: 23, layer: 0, rect: rect, alpha: 1) }

    private func check(_ windows: [Window]) throws -> Geometry {
        try identity.checkBackground(windows: windows, expected: Geometry(rect))
    }

    @Test func selectionModeCannotBeInvented() throws {
        let decoder = JSONDecoder()
        for mode in [ControlMode.background, .foreground] {
            let reply = try JSONEncoder().encode(Response(id: 1, mode: mode))
            let payload = try #require(JSONSerialization.jsonObject(with: reply) as? [String: Any])
            #expect(payload["mode"] as? String == mode.rawValue)
            let json = #"{"op":"select","id":1,"mode":"\#(mode.rawValue)"}"#
            #expect(try decoder.decode(Request.self, from: Data(json.utf8)).mode == mode)
        }
        let absent = try decoder.decode(Request.self, from: Data(#"{"op":"select","id":1}"#.utf8))
        #expect(absent.mode == nil)
        #expect(throws: DecodingError.self) {
            try decoder.decode(Request.self, from: Data(#"{"op":"select","id":1,"mode":"auto"}"#.utf8))
        }
    }

    @Test func unrelatedCoverDoesNotBlockTheTargetOrReceiveItsCursor() throws {
        let result = try check([other, target])
        #expect(result.rect == rect)
        #expect(!identity.canShowFeedback(windows: [other, target], geometry: result, panel: nil))
        let partial = Window(id: 42, pid: 23, layer: 3, rect: rect.offsetBy(dx: 599, dy: 0), alpha: 0.01)
        #expect(try check([partial, target]) == result)
        #expect(!identity.canShowFeedback(windows: [partial, target], geometry: result, panel: 42))
        let cursor = Window(id: 42, pid: getpid(), layer: 0, rect: rect, alpha: 1)
        #expect(identity.canShowFeedback(windows: [cursor, target, other], geometry: result, panel: 42))
        #expect(!identity.canShowFeedback(windows: [cursor, other, target], geometry: result, panel: 42))
        #expect(!identity.canShowFeedback(windows: [], geometry: result, panel: nil))
    }

    @Test func verifiedDockSurfaceAloneDoesNotHideTheBackgroundCursor() throws {
        let geometry = try Geometry(rect)
        let layer = Int(CGWindowLevelForKey(.dockWindow))
        let screen = CGRect(x: -1920, y: -200, width: 1920, height: 1080)
        let surface = Window(id: 39, pid: 29, layer: layer, rect: screen, alpha: 1)
        let cursor = Window(id: 42, pid: getpid(), layer: 0, rect: rect, alpha: 1)
        let partial = Window(id: 40, pid: 29, layer: layer, rect: rect.offsetBy(dx: 599, dy: 0), alpha: 1)
        func visible(_ list: [Window], panel: CGWindowID? = nil, verified: Bool = true) -> Bool {
            identity.canShowFeedback(windows: list, geometry: geometry, panel: panel,
                                     isDockSurface: { verified && $0.id == surface.id })
        }
        #expect(visible([surface, target]))
        #expect(visible([surface, cursor, target], panel: 42))
        #expect(!visible([surface, target], verified: false))
        #expect(!visible([surface, other, cursor, target], panel: 42))
        #expect(!visible([surface, cursor, partial, target], panel: 42))
        #expect(!visible([cursor, surface, target], panel: 42))
        #expect(!visible([surface, target], panel: 42))
        #expect(!visible([surface, surface, target]))
        for invalid in [
            Window(id: 39, pid: 19, layer: layer, rect: screen, alpha: 1),
            Window(id: 39, pid: 29, layer: 0, rect: screen, alpha: 1),
            Window(id: 39, pid: 29, layer: layer, rect: partial.rect, alpha: 1),
            Window(id: 39, pid: 29, layer: layer, rect: screen, alpha: 0.99),
        ] {
            #expect(!visible([invalid, target]))
        }
    }

    @Test func dockChecksCannotLookThroughAnUnrelatedWindow() {
        var samples = Set<String>()
        let allHit = identity.visibleThroughDock(frame: rect, panel: nil) { point, below in
            #expect(rect.contains(point) && below == 0)
            samples.insert(NSStringFromPoint(point))
            return identity.id
        }
        #expect(allHit && samples.count == 9)
        let throughSelf = identity.visibleThroughDock(frame: rect, panel: 42) { _, below in
            below == 0 ? 42 : identity.id
        }
        #expect(throughSelf)
        for miss: CGWindowID? in [nil, 0, 123, 42] {
            let obscured = identity.visibleThroughDock(frame: rect, panel: 42) { point, below in
                if point.x < rect.midX && point.y > rect.midY { return miss }
                return identity.id
            }
            #expect(!obscured)
        }
        let unrelated = identity.visibleThroughDock(frame: rect, panel: 42) { _, below in
            below == 0 ? 123 : identity.id
        }
        #expect(!unrelated)
    }

    @Test func restoredOrActivatedAppCanStillBeObservedIndependently() throws {
        // Both orders occur when a reopened app activates. Neither implies interaction.
        #expect(try check([target, other]).rect == rect)
        #expect(try check([other, target]).rect == rect)
        #expect(try check([target]).rect == rect)
    }

    @Test func targetAmbiguityAndLossStopBeforePosting() throws {
        for bad in [WindowIdentity(id: 0, pid: identity.pid), WindowIdentity(id: 18, pid: 0)] {
            let item = Window(id: bad.id, pid: bad.pid, layer: 0, rect: rect, alpha: 1)
            #expect(throws: Failure.unavailable) { try bad.checkBackground(windows: [item], expected: nil) }
        }
        #expect(throws: Failure.unavailable) { try check([]) }
        #expect(throws: Failure.lost) { try check([Window(id: 18, pid: 99, layer: 0, rect: rect, alpha: 1)]) }
        #expect(throws: Failure.unavailable) { try check([Window(id: 18, pid: 19, layer: 4, rect: rect, alpha: 1)]) }
        #expect(throws: Failure.unavailable) { try check([Window(id: 18, pid: 19, layer: 0, rect: rect, alpha: 0)]) }
        for box in [rect.offsetBy(dx: 0.5, dy: 0), rect.insetBy(dx: 1, dy: 0)] {
            let moved = Window(id: 18, pid: 19, layer: 0, rect: box, alpha: 1)
            #expect(throws: Failure.moved) { try check([moved]) }
            #expect(try !identity.canShowFeedback(windows: [moved], geometry: Geometry(rect), panel: nil))
        }
        for alpha in [0.0, 1.0] {
            let sibling = Window(id: 41, pid: 19, layer: 0, rect: rect.offsetBy(dx: 900, dy: 0), alpha: alpha)
            #expect(throws: Failure.unavailable) { try check([target, sibling]) }
            #expect(throws: Failure.unavailable) { try check([sibling, target]) }
        }
    }

    @MainActor @Test func partialCoveragePreservesTheTrailAndFullCoverageCancelsPresentation() throws {
        let geometry = try Geometry(rect)
        var scheduled: [@MainActor () -> Void] = []
        let overlay = try #require(CursorOverlay(geometry: geometry, enabled: true, backgroundWindow: identity) {
            scheduled.append($0)
        })
        let move = Step.move(CGPoint(x: rect.midX, y: rect.midY))
        overlay.posted(move, held: false)
        #expect(scheduled.isEmpty)
        overlay.review([target, other], displays: [rect])
        overlay.posted(move, held: false)
        #expect(scheduled.count == 1)
        #expect(overlay.motion != nil)
        let corner = Window(id: 90, pid: other.pid, layer: 0, rect: rect.offsetBy(dx: 599, dy: 499), alpha: 1)
        #expect(overlay.review([corner, target], displays: [rect]))
        #expect(overlay.motion != nil)
        #expect(!overlay.review([other, target], displays: [rect]))
        #expect(overlay.motion == nil)
        overlay.posted(move, held: false)
        let queued = try #require(scheduled.first)
        queued()
        #expect(overlay.motion == nil && overlay.windowID == nil)
        overlay.review([target], displays: [rect])
        overlay.posted(move, held: false)
        #expect(overlay.motion?.duration == 0)
        overlay.review([])
        #expect(overlay.motion == nil)
        #expect(!identity.canShowFeedback(windows: [target], geometry: geometry, panel: 42))
        let misplaced = Window(id: 42, pid: getpid(), layer: 0, rect: rect.offsetBy(dx: 1, dy: 0), alpha: 1)
        #expect(!identity.canShowFeedback(windows: [misplaced, target], geometry: geometry, panel: 42))
    }

    @MainActor @Test func onlyKnownSharingControlIsExempt() throws {
        let box = CGRect(x: rect.minX + 6, y: rect.minY + 6, width: 66, height: 20)
        let badge = Window(id: 27, pid: 19, layer: 0, rect: box, alpha: 1)
        let windows = [other, badge, target]
        let focus = WindowFocus(visible: { windows })
        func validate(_ candidate: Window) throws -> Geometry {
            try identity.checkBackground(windows: [other, candidate, target],
                                         expected: nil, isBadge: focus.isSharingBadge)
        }
        focus.beginSelection { [18, 27] }
        focus.selected(identity)
        #expect(throws: Failure.unavailable) { try validate(badge) }
        focus.beginSelection { [18] }
        focus.selected(identity)
        let geometry = try validate(badge)
        #expect(geometry.rect == rect)
        let panel = Window(id: 44, pid: getpid(), layer: 0, rect: rect, alpha: 1)
        #expect(!identity.canShowFeedback(windows: [badge, target], geometry: geometry, panel: nil))
        #expect(identity.canShowFeedback(windows: [badge, panel, target], geometry: geometry, panel: 44,
                                        isBadge: focus.isSharingBadge))
        #expect(!identity.canShowFeedback(windows: [panel, badge, target], geometry: geometry, panel: 44,
                                         isBadge: focus.isSharingBadge))
        let guardState = BackgroundFocus()
        guardState.excludeControl(box)
        #expect(throws: Failure.unavailable) {
            try guardState.checkPoint(CGPoint(x: box.midX, y: box.midY))
        }
        try guardState.checkPoint(CGPoint(x: box.midX, y: box.maxY + 1))
        #expect(throws: Failure.unavailable) {
            try validate(Window(id: 28, pid: 19, layer: 0, rect: box, alpha: 1))
        }
        #expect(throws: Failure.unavailable) {
            try validate(Window(id: 27, pid: 19, layer: 0, rect: box.offsetBy(dx: 1, dy: 0), alpha: 1))
        }
    }

    @MainActor @Test func textNeedsRecentUnambiguousClickAndUnchangedGeometry() throws {
        var time = ContinuousClock.now
        let focus = BackgroundFocus(now: { time })
        let geometry = try Geometry(rect)
        let click = Input(action: "click", x: -500, y: 128)
        func denied() throws {
            #expect(throws: Failure.focusRequired) { try focus.requireClick(in: geometry) }
        }
        try denied()
        for invalid in [Input(action: "click", x: -500, y: -69),
                        Input(action: "click", x: -200, y: 100),
                        Input(action: "click", x: -500, y: 120, button: "right"),
                        Input(action: "click", x: -500, y: 120, count: 2)] {
            focus.willSend(invalid)
            focus.didSend(invalid, in: geometry)
            try denied()
        }
        for action in ["move", "click", "scroll", "drag"] {
            focus.didSend(click, in: geometry)
            focus.willSend(Input(action: action))
            try denied()
        }
        focus.didSend(click, in: geometry)
        focus.willSend(Input(action: "key"))
        focus.willSend(Input(action: "type"))
        time = time.advanced(by: .seconds(179))
        try focus.requireClick(in: geometry)
        time = time.advanced(by: .seconds(1))
        try denied()
        focus.didSend(click, in: geometry)
        #expect(throws: Failure.unavailable) { try focus.requireClick(in: Geometry(rect.offsetBy(dx: 1, dy: 0))) }
        try denied()
        focus.didSend(click, in: geometry)
        focus.reset()
        try denied()
    }
}

private extension WindowIdentity {
    func canShowFeedback(windows: [Window], geometry: Geometry, panel: CGWindowID?,
                         isDockSurface: (Window) -> Bool = { _ in false },
                         isBadge: (Window, Window) -> Bool = { _, _ in false }) -> Bool {
        feedbackArea(windows: windows, geometry: geometry, panel: panel, screens: [geometry.rect],
                     isDockSurface: { window, _ in isDockSurface(window) }, isBadge: isBadge) != nil
    }
}
