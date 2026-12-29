import CoreGraphics
import Foundation
import Testing
@testable import ActSpaceComputerUse

@MainActor
struct InputTests {
    let geometry = try! Geometry(CGRect(x: -400, y: 20, width: 600, height: 600))
    let drag = Input(action: "drag", from: .init(x: -340, y: 60), to: .init(x: 0, y: 320))

    @Test func rejectionBeforePosting() async {
        let rejected = [
            Input(action: "move", x: .nan, y: 100), Input(action: "click", x: .infinity, y: 300),
            Input(action: "click", x: -400.25, y: 20), Input(action: "click", x: 200, y: 300),
            Input(action: "click", x: 0, y: 300, button: "right", count: 2),
            Input(action: "click", x: 0, y: 300, count: 3),
            Input(action: "drag", from: .init(x: -340, y: 60), to: .init(x: 10, y: 620)),
            Input(action: "scroll", x: -20, y: 200, deltaX: 0, deltaY: Int.min),
            Input(action: "scroll", x: -20, y: 200, deltaX: 0, deltaY: 0),
            Input(action: "key", key: "Command+Tab"), Input(action: "key", key: "Control+Option+Escape"),
            Input(action: "key", key: "Command+Q"), Input(action: "key", key: "Command+V"),
            Input(action: "type", text: "a\nb"), Input(action: "type", text: String(repeating: "字", count: 2001)),
            Input(action: "script"),
        ]
        for action in rejected {
            let dispatch = DispatchInput { _ in Issue.record("spurious release") }
            do {
                try await dispatch.run(action, expected: geometry, verify: { _ in }, hitTest: { _ in },
                                       post: { _ in Issue.record("unexpected event") })
                Issue.record("invalid action accepted")
            } catch {
                #expect(dispatch.delivery == .notSent)
                #expect(dispatch.held == nil)
            }
        }
    }

    @Test func coverageOverlappingPathRejectedBeforeDown() async {
        let dispatch = DispatchInput { _ in Issue.record("spurious release") }
        var hits = 0
        do {
            try await dispatch.run(drag, expected: geometry, verify: { _ in }, hitTest: { _ in
                hits += 1
                if hits == 10 { throw Failure.occluded }
            }, post: { _ in Issue.record("unexpected event") })
            Issue.record("obstructed drag accepted")
        } catch {
            #expect(error as? Failure == .occluded)
            #expect(dispatch.delivery == .notSent)
        }
    }

    @Test func lastMomentPermissionIdentityAndFocusChecks() async {
        for input in [Input(action: "click", x: -5, y: 100), Input(action: "type", text: "中文")] {
            for reason in [Failure.input, .focus, .occluded, .lost, .moved, .disconnected] {
                var checks = 0
                let dispatch = DispatchInput { _ in Issue.record("spurious release") }
                do {
                    try await dispatch.run(input, expected: geometry, verify: { keyboard in
                        #expect(keyboard == (input.action == "type"))
                        checks += 1
                        if checks == 2 { throw reason }
                    }, hitTest: { _ in }, post: { _ in Issue.record("unexpected event") })
                    Issue.record("guard failed")
                } catch {
                    #expect(error as? Failure == reason)
                    #expect(dispatch.delivery == .notSent)
                }
            }
        }
    }

    @Test func cancellationWhileDraggingReleasesOnlyOnce() async {
        var ups: [Release] = []
        var downs = 0
        let dispatch = DispatchInput { ups.append($0) }
        let worker = Task {
            try await dispatch.run(drag, expected: geometry, verify: { _ in }, hitTest: { _ in }, post: { _ in
                downs += 1
                withUnsafeCurrentTask { $0?.cancel() }
            })
        }
        do {
            try await worker.value
            Issue.record("cancelled action accepted")
        } catch {
            #expect(error is CancellationError)
        }
        dispatch.releaseHeld()
        #expect(dispatch.delivery == .unknown)
        #expect(dispatch.held == nil)
        #expect(downs == 1)
        #expect(ups == [.mouse(CGPoint(x: -340, y: 60), false, 1)])
    }

    @Test func midDragLossStopsBeforeNextStepAndReleasesLastSafePoint() async {
        var ups: [Release] = []
        var delivered = 0
        let dispatch = DispatchInput { ups.append($0) }
        do {
            try await dispatch.run(drag, expected: geometry, verify: { _ in
                if delivered == 2 { throw Failure.moved }
            }, hitTest: { _ in }, post: { _ in delivered += 1 })
            Issue.record("continued after window moved")
        } catch {
            #expect(error as? Failure == .moved)
        }
        #expect(delivered == 2)
        #expect(ups.count == 1)
        #expect(ups.first == (try? drag.steps()[1].held))
        #expect(dispatch.delivery == .unknown)
    }

    @Test func normalDragEndsAtDestinationAndReleases() async throws {
        var ups: [Release] = []
        let dispatch = DispatchInput { ups.append($0) }
        var hits = 0
        try await dispatch.run(drag, expected: geometry, verify: { _ in }, hitTest: { _ in hits += 1 }, post: { _ in })
        #expect(hits == 62)
        #expect(dispatch.delivery == .sent)
        #expect(dispatch.held == nil)
        #expect(ups == [.mouse(CGPoint(x: 0, y: 320), false, 1)])
    }

    @Test func backgroundDragTakesBoundedStepsWithExactEndpoints() throws {
        for (length, count) in [(25.0, 30), (100.0, 40), (201.0, 81), (400.0, 150)] {
            let path = Input(action: "drag", from: .init(x: -310, y: 120), to: .init(x: -310 + length, y: 120))
            let steps = try path.steps(mode: .background)
            #expect(steps.count == count + 1)
            #expect(steps.first?.point == CGPoint(x: -310, y: 120))
            #expect(steps.last?.point == CGPoint(x: -310 + length, y: 120))
            #expect(try path.steps().count == 31)
        }
        let invalid = Input(action: "drag", from: .init(x: -340, y: 60), to: .init(x: .infinity, y: 120))
        #expect(throws: Failure.bounds) { try invalid.steps(mode: .background) }
    }

    @Test func failedReleaseNeverReportsSuccessOrAllowsMoreInput() async throws {
        let destination = WindowEvent(id: 0, geometry: geometry)
        var attempts = 0
        let dispatch = DispatchInput { release in
            attempts += 1
            let up = UpEvent(pid: 0, release: release, route: .background(destination))
            try up.post(#require(CGEvent(source: nil)))
        }
        var posts = 0
        for _ in 0..<2 {
            do {
                try await dispatch.run(Input(action: "type", text: "途中"), expected: geometry,
                                       mode: .background, verify: { _ in }, hitTest: { _ in },
                                       post: { _ in posts += 1 })
                Issue.record("continued without a release")
            } catch { #expect(error as? Failure == .disconnected) }
        }
        dispatch.releaseHeld()
        #expect(dispatch.releaseFailed)
        #expect(dispatch.delivery == .unknown)
        #expect(posts == 1 && attempts == 1)
    }

    @Test func clicksHoverAndWheel() async throws {
        let point = CGPoint(x: -100, y: 55)
        var ups: [Release] = []
        let dispatch = DispatchInput { ups.append($0) }
        var points: [CGPoint] = []
        let actions = [
            Input(action: "click", x: -100, y: 55), Input(action: "click", x: -100, y: 55, count: 2),
            Input(action: "click", x: -100, y: 55, button: "right"), Input(action: "move", x: -100, y: 55),
            Input(action: "scroll", x: -100, y: 55, deltaX: 17, deltaY: 30),
        ]
        for action in actions {
            try await dispatch.run(action, expected: geometry, verify: { _ in }, hitTest: { _ in }, post: { step in
                if let location = step.point { points.append(location) }
                if case .scroll(_, let x, let y) = step { #expect(x == -17 && y == -30) }
            })
        }
        #expect(points == Array(repeating: point, count: 7))
        #expect(ups == [.mouse(point, false, 1), .mouse(point, false, 1), .mouse(point, false, 2), .mouse(point, true, 1)])
    }

    @Test func backgroundClickMovesIntoTheTargetBeforePressing() throws {
        let point = CGPoint(x: -100, y: 55)
        let action = Input(action: "click", x: point.x, y: point.y)
        let steps = try action.steps(mode: .background)
        #expect(steps.count == 2)
        #expect(steps[0].point == point)
        #expect(steps[1].point == point)
        if case .move = steps[0] {} else { Issue.record("background click must hover first") }
        if case .press(point, false, 1) = steps[1] {} else { Issue.record("background click must press once") }
    }

    @Test func unicodePunctuationAndShortcuts() async throws {
        let text = String(repeating: "a", count: 19) + "🌲中文！"
        var chunks: [String] = []
        var ups: [Release] = []
        let dispatch = DispatchInput { ups.append($0) }
        try await dispatch.run(Input(action: "type", text: text), expected: geometry, verify: { _ in },
                               hitTest: { _ in Issue.record("unexpected point") }, post: { step in
            guard case .key(_, _, let units?) = step else { Issue.record("missing units"); return }
            #expect(units.count <= 20)
            chunks.append(String(decoding: units, as: UTF16.self))
        })
        #expect(chunks.joined() == text)
        #expect(ups == [.key(0), .key(0)])
        let allowed = ["Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "ArrowLeft", "ArrowRight",
                       "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Shift+Tab", "Command+A",
                       "Command+Z", "Command+Shift+Z"]
        for key in allowed {
            try await dispatch.run(Input(action: "key", key: key), expected: geometry, verify: { _ in },
                                   hitTest: { _ in }, post: { step in
                guard case .key(_, let flags, _) = step else { Issue.record("wrong step"); return }
                #expect(flags.contains(.maskCommand) == key.contains("Command"))
                #expect(flags.contains(.maskShift) == key.contains("Shift"))
            })
        }
        #expect(ups.count == allowed.count + chunks.count)
        #expect(dispatch.held == nil)
    }
}
