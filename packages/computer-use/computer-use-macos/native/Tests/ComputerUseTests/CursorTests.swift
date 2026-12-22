import CoreGraphics
import Foundation
import QuartzCore
import Testing
@testable import ActSpaceComputerUse

@MainActor
struct CursorTests {
    let window = try! Geometry(CGRect(x: -320, y: -120, width: 300, height: 160))
    let start = CGPoint(x: -300, y: -100)
    let end = CGPoint(x: -95, y: -40)

    private func motion(_ step: Step, after previous: CursorMotion? = nil, at time: Double = 0,
                        held: Bool = false, reduced: Bool = false) throws -> CursorMotion {
        try #require(CursorMotion(previous: previous, step: step, held: held, geometry: window,
                                  now: time, reduced: reduced))
    }

    @Test func protocolIsOptionalAndCleanupIsOutOfBand() throws {
        func decode(_ message: String) throws -> Request {
            try JSONDecoder().decode(Request.self, from: Data(message.utf8))
        }
        #expect(try decode(#"{"id":1,"op":"select"}"#).visualCursor == nil)
        #expect(try decode(#"{"id":1,"op":"select","visualCursor":false}"#).visualCursor == false)
        let cleanup = try decode(#"{"id":0,"op":"hideCursor"}"#)
        #expect(cleanup.id == 0 && cleanup.op == "hideCursor")
        let session = Session()
        session.receive(cleanup)
        session.receive(cleanup)
    }

    @Test func onlyNotifiesAfterAcceptedMousePosts() async throws {
        let dispatch = DispatchInput { _ in }
        var notices = 0
        for action in [Input(action: "type", text: "测试"), Input(action: "key", key: "Tab"),
                       Input(action: "click", x: -19, y: 0), Input(action: "move", x: -100, y: 0)] {
            do {
                try await dispatch.run(action, expected: window, verify: { _ in }, hitTest: { _ in }, post: { step in
                    if step.point != nil { throw Failure.send }
                }, didPost: { _, _ in notices += 1 })
                #expect(action.action == "type" || action.action == "key")
            } catch { #expect(error as? Failure == .send || error as? Failure == .bounds) }
        }
        #expect(notices == 0)
        var posted = 0
        var ups = 0
        let clicks = DispatchInput { _ in ups += 1 }
        try await clicks.run(Input(action: "click", x: -90, y: 0, count: 2), expected: window,
                             verify: { _ in }, hitTest: { _ in }, post: { _ in posted += 1 }, didPost: { _, held in
            notices += 1
            #expect(!held && notices == posted && notices == ups)
        })
        #expect(notices == 2)
    }

    @Test func dragUsesPostedSamplesAndReleasesBeforeFinalFrame() async throws {
        var events: [CGPoint] = []
        var frames: [CursorMotion] = []
        var releases: [Release] = []
        let dispatch = DispatchInput { releases.append($0) }
        let action = Input(action: "drag", from: .init(x: start.x, y: start.y), to: .init(x: end.x, y: end.y))
        try await dispatch.run(action, expected: window, verify: { _ in }, hitTest: { _ in }, post: { step in
            events.append(try #require(step.point))
        }, didPost: { step, held in
            #expect(held == releases.isEmpty)
            if let frame = try? motion(step, after: frames.last, held: held) { frames.append(frame) }
        })
        #expect(events.count == 31 && events.count == frames.count)
        for (index, frame) in frames.enumerated() {
            let sample = events[index]
            #expect(frame.duration == 0)
            #expect(frame.target == CGPoint(x: sample.x + 320, y: 40 - sample.y))
            #expect(frame.effect == .drag(index < 30))
        }
        #expect(releases == [.mouse(end, false, 1)])
    }

    @Test func logicalCoordinatesDoNotChangeWithScale() throws {
        #expect(window.panelFrame(mainHeight: 900) == CGRect(x: -320, y: 860, width: 300, height: 160))
        for scale: CGFloat in [1, 2] {
            let canvas = CursorCanvas(size: window.rect.size, scale: scale)
            let offset = 0.5 / scale
            for x in [offset, window.width - offset] {
                for y in [offset, window.height - offset] {
                    let move = try motion(.move(CGPoint(x: window.x + x, y: window.y + y)))
                    canvas.draw(move, at: 0)
                    #expect(canvas.root.masksToBounds)
                    #expect(canvas.pointer.contentsScale == scale)
                    #expect(canvas.pointer.position == CGPoint(x: x, y: window.height - y))
                    let arrow = canvas.pointer.convert(try #require(canvas.pointer.path?.boundingBox), to: canvas.root)
                    #expect(canvas.root.bounds.contains(arrow))
                }
            }
        }
    }

    @Test func downsampledFrameUsesLogicalPointOnlyOnce() throws {
        let target = try Geometry(CGRect(x: -4048, y: 80, width: 3000, height: 1500))
        let frame = try ImageSize(geometry: target, scale: 2)
        #expect(frame.width == 4096 && frame.height == 2048)
        for pixel in [CGPoint.zero, CGPoint(x: 2048, y: 1024), CGPoint(x: 4095, y: 2047)] {
            let x = (pixel.x + 0.5) * target.width / CGFloat(frame.width)
            let y = (pixel.y + 0.5) * target.height / CGFloat(frame.height)
            let step = Step.move(CGPoint(x: target.x + x, y: target.y + y))
            let tip = try #require(CursorMotion(previous: nil, step: step, held: false, geometry: target,
                                                now: 0, reduced: false)).target
            #expect(abs(tip.x - x) < 0.0001 && abs(tip.y + y - target.height) < 0.0001)
        }
    }

    @Test func curvedGlideIsInterruptibleBoundedAndFades() throws {
        let first = try motion(.move(start))
        let second = try motion(.move(end), after: first)
        let middle = second.duration * 0.5
        let here = second.position(at: middle)
        #expect(here.x > first.target.x && here.x < second.target.x)
        #expect(abs((here.y - first.target.y) * 205 + (here.x - first.target.x) * 60) > 1)
        let tail = second.trail(at: middle)
        #expect(tail.first == here && tail.count > 1 && tail.count <= 9)
        let last = try #require(tail.last)
        #expect(hypot(last.x - here.x, last.y - here.y) <= 72.01)
        #expect(try motion(.move(start), after: second, at: middle).origin == here)
        #expect(second.position(at: 0.22) == second.target)
        #expect(second.trail(at: 0.35).isEmpty)
        let fading = second.opacity(at: second.duration + 0.63)
        #expect(fading > 0 && fading < 1)
        #expect(second.opacity(at: 0.99) == 0)
        let reduced = try motion(.move(end), after: first, reduced: true)
        #expect(reduced.position(at: 0) == reduced.target && reduced.trail(at: 0).isEmpty)
    }

    @Test func rippleCountAndScrollDirectionMatchTheEvent() throws {
        let canvas = CursorCanvas(size: window.rect.size, scale: 2)
        let click = try motion(.press(start, false, 1))
        canvas.draw(click, at: 0.06)
        #expect(canvas.pointer.affineTransform().a < 1)
        #expect(!canvas.rings[0].isHidden && canvas.rings[1].isHidden)
        let double = try motion(.press(start, false, 2), after: click, at: 0.06)
        canvas.draw(double, at: 0.18)
        #expect(canvas.rings.allSatisfy { !$0.isHidden })
        #expect(canvas.rings[0].path!.boundingBox.width > canvas.rings[1].path!.boundingBox.width)
        let move = try motion(.move(end), after: double, at: 0.4)
        let wheel = try motion(.scroll(end, -10, -100), after: move, at: 0.408)
        #expect(wheel.start == move.start && wheel.duration == move.duration)
        canvas.draw(wheel, at: 0.7)
        #expect(!canvas.wheel.isHidden && canvas.rings.allSatisfy { $0.isHidden })
        #expect(canvas.wheel.affineTransform().a > 0 && canvas.wheel.position.y < wheel.target.y)
        let horizontal = try motion(.scroll(end, -20, 0))
        canvas.draw(horizontal, at: 0.1)
        #expect(canvas.wheel.position.x > horizontal.target.x && canvas.wheel.position.y == horizontal.target.y)
        canvas.draw(wheel, at: 1.5)
        #expect(canvas.root.opacity == 0 && canvas.wheel.isHidden)
    }

    @Test func disabledOrCancelledNeverPresentsAndResumeHasNoOldTip() throws {
        var scheduled: [@MainActor () -> Void] = []
        let disabled = CursorOverlay(geometry: window, enabled: false) { scheduled.append($0) }
        disabled?.posted(.press(start, false, 1), held: false)
        #expect(disabled == nil && scheduled.isEmpty)
        let cursor = try #require(CursorOverlay(geometry: window, enabled: nil) { scheduled.append($0) })
        cursor.posted(.press(start, false, 1), held: false)
        for _ in 0..<1000 { cursor.posted(.move(end), held: false) }
        #expect(scheduled.count == 1)
        #expect(cursor.motion?.effect == .move && cursor.windowID == nil)
        cursor.hide()
        #expect(cursor.motion == nil && cursor.windowID == nil)
        scheduled.removeFirst()()
        #expect(cursor.motion == nil && cursor.windowID == nil)
        let resumed = try #require(CursorOverlay(geometry: window, enabled: true) { scheduled.append($0) })
        resumed.posted(.move(start), held: false)
        #expect(resumed.motion?.duration == 0 && resumed.motion?.origin == resumed.motion?.target)
        resumed.hide()
    }

    @Test func repeatedUpdatesKeepFixedLayerCount() throws {
        let canvas = CursorCanvas(size: window.rect.size, scale: 2)
        let count = canvas.root.sublayers?.count
        var current = try motion(.move(start))
        for index in 1...10_000 {
            let now = Double(index) / 240
            current = try motion(.move(index.isMultiple(of: 2) ? start : end), after: current, at: now)
            canvas.draw(current, at: now)
            if index == 1000 || index == 10_000 {
                #expect(canvas.root.sublayers?.count == count)
                #expect(canvas.root.sublayers?.allSatisfy { $0.animationKeys()?.isEmpty != false } == true)
            }
        }
    }
}
