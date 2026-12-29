import CoreGraphics
import Foundation
import Testing
@testable import ActSpaceComputerUse

struct WindowTests {
    let identity = WindowIdentity(id: 18, pid: 19)
    let screen = CGRect(x: -1920, y: -200, width: 1920, height: 1080)
    let rect = CGRect(x: -800, y: -100, width: 600, height: 500)
    var target: Window { Window(id: 18, pid: 19, layer: 0, rect: rect, alpha: 1) }

    func validate(_ windows: [Window], front: pid_t = 19, keyboard: Bool = false) throws -> Geometry {
        try identity.check(front: front, windows: windows, screens: [screen], expected: Geometry(rect),
                           keyboard: keyboard)
    }

    @Test func singleDirectPointerStillRequiresActiveTargetAndUncoveredHit() throws {
        func direct(_ other: Window, front: pid_t = 19, keyboard: Bool = false) throws -> Geometry {
            try identity.check(front: front, windows: [other, target], screens: [screen], expected: Geometry(rect),
                               keyboard: keyboard, singleAction: true)
        }
        let side = rect.offsetBy(dx: -800, dy: 0)
        let other = Window(id: 77, pid: 24, layer: 0, rect: side, alpha: 1)
        _ = try direct(other)
        #expect(throws: Failure.focus) { try validate([other, target]) }
        #expect(throws: Failure.focus) { try direct(other, front: other.pid) }
        #expect(throws: Failure.focus) { try direct(other, keyboard: true) }
        #expect(throws: Failure.focus) { try direct(Window(id: 77, pid: 19, layer: 0, rect: side, alpha: 1)) }
        let overlap = Window(id: 77, pid: 24, layer: 0, rect: rect.offsetBy(dx: -599, dy: 0), alpha: 1)
        #expect(throws: Failure.occluded) { try direct(overlap) }
        #expect(throws: Failure.occluded) { try identity.hitTest(rect.origin) { _, _ in other.id } }
    }

    @Test func testSingleWindowSupportsNegativeOriginsAndOpenUpperBounds() throws {
        let geometry = try validate([target], keyboard: true)
        #expect(geometry.contains(CGPoint(x: -800, y: -100)))
        #expect(geometry.contains(CGPoint(x: -200.25, y: 399.75)))
        #expect(!geometry.contains(CGPoint(x: -200, y: 0)))
        #expect(!geometry.contains(CGPoint(x: -400, y: 400)))
        #expect(!geometry.contains(CGPoint(x: CGFloat.nan, y: 1)))
        #expect(throws: Failure.self) { try Geometry(CGRect(x: 0, y: 0, width: 0, height: 300)) }
    }

    @Test func testSameProcessKeyAmbiguityAndNonOverlappingFocusSwitch() throws {
        let other = Window(id: 77, pid: 19, layer: 0, rect: rect.offsetBy(dx: -800, dy: 0), alpha: 1)
        _ = try validate([target, other])
        #expect(throws: Failure.focus) { try validate([target, other], keyboard: true) }
        for keyboard in [true, false] {
            #expect(throws: Failure.focus) { try validate([other, target], keyboard: keyboard) }
            #expect(throws: Failure.self) { try validate([target], front: 99, keyboard: keyboard) }
        }
    }

    @Test func testOcclusionAndBounds() throws {
        let overlay = Window(id: 77, pid: 22, layer: 8, rect: rect.offsetBy(dx: 599, dy: 0), alpha: 0.1)
        for keyboard in [false, true] {
            #expect(throws: Failure.occluded) { try validate([overlay, target], keyboard: keyboard) }
        }
        _ = try validate([target, overlay])
        #expect(throws: Failure.self) { try identity.check(front: 19, windows: [target], screens: [rect.insetBy(dx: 1, dy: 0)],
                                                expected: nil, keyboard: false) }
    }

    @Test func passThroughOverlaysDoNotBlockTheForegroundWindow() throws {
        let desktop = Window(id: 24, pid: 32, layer: 20, rect: screen, alpha: 1)
        let highlight = Window(id: 25, pid: 35, layer: 102,
                               rect: CGRect(x: -400, y: -149, width: 126, height: 126), alpha: 1)
        for keyboard in [true, false] {
            var checks = 0
            _ = try identity.check(front: 19, windows: [highlight, desktop, target], screens: [screen],
                                   expected: Geometry(rect), keyboard: keyboard) { point, below in
                #expect(rect.contains(point))
                #expect(below == 0)
                checks += 1
                return target.id
            }
            #expect(checks >= 10)
        }
    }

    @Test func rejectPartialAndCompleteObstructionEvenUnderPassThroughSurface() throws {
        let glass = Window(id: 24, pid: 32, layer: 20, rect: screen, alpha: 1)
        let blocker = Window(id: 25, pid: 35, layer: 3,
                             rect: CGRect(x: -400, y: -149, width: 126, height: 126), alpha: 1)
        for keyboard in [false, true] {
            for blocked in [rect, blocker.rect] {
                #expect(throws: Failure.occluded) {
                    try identity.check(front: 19, windows: [glass, blocker, target], screens: [screen],
                                       expected: Geometry(rect), keyboard: keyboard) { point, _ in
                        blocked.contains(point) ? blocker.id : target.id
                    }
                }
            }
            var calls = 0
            #expect(throws: Failure.occluded) {
                try identity.check(front: 19, windows: [glass, target], screens: [screen],
                                   expected: nil, keyboard: keyboard) { _, _ in
                    calls += 1
                    return calls == 5 ? nil : target.id
                }
            }
            #expect(calls == 5)
        }
    }

    @Test func ordinaryWindowsCannotBecomePassThroughOverlays() throws {
        for owner in [pid_t(19), pid_t(20)] {
            for bounds in [rect, rect.offsetBy(dx: -800, dy: 0)] {
                let foreground = Window(id: 29, pid: owner, layer: 0, rect: bounds, alpha: 1)
                #expect(throws: Failure.self) {
                    try identity.check(front: 19, windows: [foreground, target], screens: [screen],
                                       expected: nil, keyboard: false) { _, _ in target.id }
                }
            }
        }
    }

    var indicator: Window {
        Window(id: 78, pid: 19, layer: 0, rect: CGRect(x: rect.minX + 6, y: rect.minY + 6, width: 66, height: 20),
               alpha: 1)
    }

    func indicatorHit(_ point: CGPoint, below: CGWindowID) -> CGWindowID? {
        if below == 0, indicator.rect.contains(point) { return indicator.id }
        return target.id
    }

    @Test func titleAccessoryNeedsAnExactHitChainAndDoesNotProveKeyboardFocus() throws {
        let windows = [Window(id: 24, pid: 32, layer: 20, rect: screen, alpha: 1), indicator, target]
        _ = try identity.check(front: 19, windows: windows, screens: [screen],
                               expected: Geometry(rect), keyboard: false, hit: indicatorHit)
        #expect(throws: Failure.focus) {
            try identity.check(front: 19, windows: windows, screens: [screen],
                               expected: Geometry(rect), keyboard: true, hit: indicatorHit)
        }
        for wrongHit in [nil, indicator.id, target.id] {
            #expect(throws: Failure.self) {
                try identity.check(front: 19, windows: [indicator, target], screens: [screen],
                                   expected: nil, keyboard: false) { _, _ in wrongHit }
            }
        }
        #expect(throws: Failure.self) {
            try identity.check(front: 19, windows: [indicator, target], screens: [screen],
                               expected: nil, keyboard: false) { point, below in
                if below == indicator.id { return 99 }
                return indicatorHit(point, below: below)
            }
        }
    }

    @Test func onlyExactHelperPanelMayBeSkippedOnce() throws {
        let panel = Window(id: 44, pid: getpid(), layer: 3, rect: rect, alpha: 1)
        _ = try identity.check(front: 19, windows: [panel, target], screens: [screen], expected: nil,
                               keyboard: true, cursor: panel.id)
        let foreign = Window(id: 44, pid: 32, layer: 3, rect: rect, alpha: 1)
        for impostor in [foreign, Window(id: 45, pid: getpid(), layer: 3, rect: rect, alpha: 1)] {
            #expect(throws: Failure.occluded) {
                try identity.check(front: 19, windows: [impostor, target], screens: [screen],
                                   expected: nil, keyboard: true, cursor: panel.id) { _, _ in impostor.id }
            }
        }
        for next in [target.id, indicator.id, 0, nil] {
            var queries: [CGWindowID] = []
            let result = Window.firstHit(below: 0, cursor: panel.id, owner: { _ in getpid() }) { below in
                queries.append(below)
                return below == 0 ? panel.id : next
            }
            #expect(queries == [0, panel.id])
            #expect(result == next)
        }
        #expect(Window.firstHit(below: 0, cursor: panel.id, owner: { _ in 32 }) { _ in panel.id } == nil)
        #expect(Window.firstHit(below: 0, cursor: panel.id, owner: { _ in nil }) { _ in panel.id } == nil)
    }

    @Test @MainActor func accessoryClicksAndDragCrossingsAreRejectedBeforeAnyEvent() async throws {
        let geometry = try Geometry(rect)
        for action in [Input(action: "click", x: -760, y: -84),
                       Input(action: "drag", from: .init(x: -760, y: -98), to: .init(x: -760, y: 150))] {
            let dispatch = DispatchInput { _ in Issue.record("unexpected release") }
            do {
                try await dispatch.run(action, expected: geometry, verify: { keyboard in
                    _ = try identity.check(front: 19, windows: [indicator, target], screens: [screen],
                                           expected: geometry, keyboard: keyboard, hit: indicatorHit)
                }, hitTest: { try identity.hitTest($0, hit: indicatorHit) },
                   post: { _ in Issue.record("unexpected dispatch") })
                Issue.record("untrusted point accepted")
            } catch {
                #expect(error as? Failure == .occluded)
                #expect(dispatch.delivery == .notSent)
            }
        }
    }

    @Test @MainActor func keyboardRequiresNewControlAndCompletedLeftClick() throws {
        let geometry = try Geometry(rect)
        let click = Input(action: "click", x: -500, y: 200)
        var windows = [target]
        var hardware: UInt32 = 7
        var time = ContinuousClock.now
        let focus = WindowFocus(visible: { windows }, counters: { [hardware] }, now: { time })
        focus.beginSelection { Set(windows.map(\.id)) }
        windows = [indicator, target]
        focus.selected(identity)
        func checkKeys() throws {
            let control = focus.control(for: identity, windows: windows, expected: geometry, hit: indicatorHit)
            _ = try identity.check(front: 19, windows: windows, screens: [screen],
                                   expected: geometry, keyboard: true, keyboardControl: control, hit: indicatorHit)
        }
        #expect(throws: Failure.focus) { try checkKeys() }
        for invalid in [Input(action: "click", x: -500, y: -90), Input(action: "click", x: -500, y: 200, count: 2),
                        Input(action: "click", x: -500, y: 200, button: "right"), Input(action: "move", x: -500, y: 200)] {
            focus.willSend(invalid)
            focus.didSend(invalid, in: geometry)
            #expect(throws: Failure.focus) { try checkKeys() }
        }
        focus.willSend(click)
        #expect(throws: Failure.focus) { try checkKeys() }
        hardware += 1
        focus.didSend(click, in: geometry)
        #expect(throws: Failure.focus) { try checkKeys() }
        func clicked() {
            focus.willSend(click)
            focus.didSend(click, in: geometry)
        }
        clicked()
        time = time.advanced(by: .seconds(120))
        for input in [Input(action: "type", text: String(repeating: "中文", count: 30)), Input(action: "key", key: "Enter")] {
            focus.willSend(input)
            for _ in try input.steps() { try checkKeys() }
            focus.didSend(input, in: geometry)
        }
        hardware += 1
        #expect(throws: Failure.focus) { try checkKeys() }
        clicked()
        time = time.advanced(by: .seconds(180))
        #expect(throws: Failure.focus) { try checkKeys() }
        clicked()
        let covered = focus.control(for: identity, windows: windows, expected: geometry) { point, _ in
            #expect(point == CGPoint(x: -500, y: 200))
            return 99
        }
        #expect(covered == nil)
        #expect(throws: Failure.focus) { try checkKeys() }
        clicked()
        focus.resetClick()
        #expect(throws: Failure.focus) { try checkKeys() }
        clicked()
        windows.append(Window(id: 330, pid: 19, layer: 0, rect: rect.offsetBy(dx: -800, dy: 0), alpha: 1))
        #expect(throws: Failure.focus) { try checkKeys() }
        windows.removeLast()
        #expect(throws: Failure.focus) { try checkKeys() }
        clicked()
        windows[0] = Window(id: 81, pid: 19, layer: 0, rect: indicator.rect, alpha: 1)
        #expect(focus.control(for: identity, windows: windows, expected: geometry, hit: indicatorHit) == nil)
    }

    @Test @MainActor func staleOrUnanchoredControlsCannotAuthorizeTyping() throws {
        let geometry = try Geometry(rect)
        let click = Input(action: "click", x: -500, y: 200)
        for initial in [[indicator, target], []] {
            var windows = initial
            let focus = WindowFocus(visible: { windows }, counters: { [1] })
            focus.beginSelection { Set(windows.map(\.id)) }
            windows = [indicator, target]
            focus.selected(identity)
            focus.willSend(click)
            focus.didSend(click, in: geometry)
            #expect(focus.control(for: identity, windows: windows, expected: geometry, hit: indicatorHit) == nil)
        }
        for bounds in [indicator.rect.offsetBy(dx: 1, dy: 0), indicator.rect.offsetBy(dx: 0, dy: 100),
                       indicator.rect.insetBy(dx: -1, dy: 0)] {
            let fake = Window(id: indicator.id, pid: 19, layer: 0, rect: bounds, alpha: 1)
            for keyboard in [true, false] {
                #expect(throws: Failure.focus) {
                    try identity.check(front: 19, windows: [fake, target], screens: [screen],
                                       expected: geometry, keyboard: keyboard, keyboardControl: fake.id, hit: indicatorHit)
                }
            }
        }
    }

    @Test @MainActor func delayedControlHasOneShortBindingWindow() throws {
        let geometry = try Geometry(rect)
        for delay in [1, 3] {
            var windows = [target]
            var time = ContinuousClock.now
            let focus = WindowFocus(visible: { windows }, counters: { [1] }, now: { time })
            focus.beginSelection { [target.id] }
            var retry: (@MainActor () -> Void)?
            focus.selected(identity) { retry = $0 }
            windows = [indicator, target]
            time = time.advanced(by: .seconds(delay))
            let resume = try #require(retry)
            resume()
            let click = Input(action: "click", x: -500, y: 200)
            focus.willSend(click)
            focus.didSend(click, in: geometry)
            let control = focus.control(for: identity, windows: windows, expected: geometry, hit: indicatorHit)
            #expect(control == (delay == 1 ? indicator.id : nil))
        }
    }

    @Test func onScreenSameProcessWindowWithZeroAlphaIsStillAmbiguousForKeys() throws {
        let hidden = Window(id: 88, pid: 19, layer: 0, rect: rect, alpha: 0)
        for windows in [[hidden, target], [target, hidden]] {
            #expect(throws: Failure.focus) { try validate(windows, keyboard: true) }
        }
    }

    @Test func testReplacementMoveResizeAndMinimize() throws {
        #expect(throws: Failure.self) { try validate([]) }
        let replacement = Window(id: 18, pid: 99, layer: 0, rect: rect, alpha: 1)
        #expect(throws: Failure.lost) { try validate([replacement]) }
        for changed in [rect.offsetBy(dx: 1, dy: 0), rect.insetBy(dx: 1, dy: 1)] {
            let moved = Window(id: 18, pid: 19, layer: 0, rect: changed, alpha: 1)
            #expect(throws: Failure.moved) { try validate([moved]) }
        }
        #expect(throws: Failure.self) { try validate([Window(id: 42, pid: 19, layer: 0, rect: rect, alpha: 1)]) }
    }
}
