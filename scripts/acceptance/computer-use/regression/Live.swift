import AppKit
import ScreenCaptureKit

private struct CheckFailed: Error {
    let reason: String
}

private func check(_ condition: Bool, _ description: String) throws {
    guard condition else { throw CheckFailed(reason: description) }
    print("PASS", description)
}

@main @MainActor
struct LiveRegression {
    static func main() {
        if CommandLine.arguments.dropFirst() == ["--release-monitor"] { ReleaseMonitor.run(); return }
        if CommandLine.arguments.dropFirst() == ["--target"] { TestEditor.run(); return }
        if CommandLine.arguments.dropFirst() == ["--second-target"] { TestEditor.run(secondary: true); return }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do { try await exercise(app) }
            catch { print("FAIL", error); exit(1) }
            exit(0)
        }
        app.run()
        print("FAIL event loop ended before regression completed")
        exit(1)
    }

    private static func launchTarget(secondary: Bool = false) throws -> (Process, CGWindowID) {
        let child = Process(), pipe = Pipe()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = [secondary ? "--second-target" : "--target"]
        child.standardOutput = pipe
        try child.run()
        let number = String(decoding: pipe.fileHandleForReading.availableData, as: UTF8.self)
        guard let id = UInt32(number.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            if child.isRunning { child.terminate(); child.waitUntilExit() }
            throw Failure.lost
        }
        return (child, id)
    }

    private static func verifyFeedback(_ overlay: CursorOverlay, _ rect: Geometry, _ content: NSView,
                                       _ live: LiveWindow, _ before: Capture, _ filter: SCContentFilter) async throws {
        let start = NSEvent.mouseLocation
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let initialState = try String(contentsOfFile: "target.state", encoding: .utf8)
        let x = rect.x, y = rect.y
        try await overlay.display(.init(action: "say", text: "正在核对结果", x: x + 60, y: y + 80))
        try check(content.subviews.contains { $0 is SpeechBubble } && content.window?.ignoresMouseEvents == true,
                  "visible speech follows the independent pointer on a click-through panel")
        let oval = OverlayFeedback.Mark(kind: "circle", x: x + 50, y: y + 90, x2: x + 140, y2: y + 130, number: 1)
        let hint = OverlayFeedback.Mark(kind: "hint", x: x + 40, y: y + 160, x2: x + 125, y2: y + 185, label: "在哪儿看明细？")
        try await overlay.display(.init(action: "draw", marks: [oval]))
        try check(!content.subviews.contains { $0 is SpeechBubble }, "draw replaces speech without an input")
        let text = "可清理的空间是 12 GB\n1. 先查看明细"
        try await overlay.display(.init(action: "answer", text: text, marks: [oval, hint]))
        try await Task.sleep(for: .milliseconds(200))
        _ = try live.check(rect)
        guard let card = overlay.answer, let view = card.contentView, let panel = content.window else { throw Failure.occluded }
        try check(card.isVisible && !card.canBecomeKey && !card.canBecomeMain && !card.isKeyWindow &&
                  panel.frame.contains(card.frame), "answer inside visible target without taking focus")
        let buttons = view.subviews.compactMap { $0 as? NSButton }
        guard let copy = buttons.first(where: { $0.toolTip == "复制回答" }),
              let point = buttons.first(where: { $0.title == hint.label }) else { throw Failure.invalid }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        card.copyDestination = board
        copy.performClick(nil)
        try check(board.string(forType: .string) == text, "explicit copy into isolated pasteboard")
        let image = try await live.observeFrame(filter: filter, geometry: rect)
        try check(image.png == before.png && overlay.answer === card, "annotations and answer excluded from target capture")
        // An external cursor/palette may be next to the hint. It overlaps the
        // answer, but the requested location and its arrow are fully exposed.
        let cover = NSPanel(contentRect: CGRect(x: panel.frame.maxX - 110, y: panel.frame.maxY - 165, width: 96, height: 100),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        cover.hidesOnDeactivate = false
        cover.animationBehavior = .none
        cover.isReleasedWhenClosed = false
        cover.ignoresMouseEvents = true
        cover.order(.above, relativeTo: card.windowNumber)
        defer { cover.close() }
        point.performClick(nil)
        try await Task.sleep(for: .milliseconds(580))
        _ = try live.check(rect)
        try check(overlay.answer == nil && !card.isVisible && overlay.hasAnnotations && content.subviews.contains { $0 is SpeechBubble },
                  "follow-up points locally and dismisses the card")
        let coverID = cover.windowNumber
        try check(try Window.visible().contains(where: { $0.id == coverID }), "temporary pointer cover was visible")
        cover.orderOut(nil)
        CATransaction.flush()
        for _ in 0..<10 {
            if try !Window.visible().contains(where: { $0.id == coverID }) { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        try check(try !Window.visible().contains(where: { $0.id == coverID }), "temporary pointer cover removed")
        try check(try String(contentsOfFile: "target.state", encoding: .utf8) == initialState,
                  "feedback preserves target input counters")
        try check(NSWorkspace.shared.frontmostApplication?.processIdentifier == front, "feedback preserves foreground")
        try check(NSEvent.mouseLocation == start, "feedback preserves real pointer")
        try await overlay.display(.init(action: "draw", marks: []))
        try check(!overlay.hasAnnotations && !content.subviews.contains { $0 is SpeechBubble }, "empty marks clear speech and annotations")
    }

    private static func exercise(_ app: NSApplication) async throws {
        try SystemPermissions().requireBoth()
        try verifyRunningBrowser()
        let monitor = try ReleaseMonitor {}
        defer { monitor.close() }
        let (child, id) = try launchTarget()
        defer { if child.isRunning { child.terminate(); child.waitUntilExit() } }
        let pid = child.processIdentifier
        guard let target = NSRunningApplication(processIdentifier: pid) else { throw Failure.lost }
        try await Task.sleep(for: .milliseconds(300))
        let initialFront = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let initialPointer = NSEvent.mouseLocation
        let initialMoves = CGEventSource.counterForEventType(.hidSystemState, eventType: .mouseMoved)
        let identity = WindowIdentity(id: id, pid: pid)
        var cursor: CursorOverlay?
        let live = LiveWindow(identity: identity, application: target, mode: .background,
                              cursor: { cursor }, generation: try ProcessGeneration.current(pid))
        // The freshly ordered window can still be settling. Establish the
        // initial geometry only once ScreenCaptureKit has enumerated it.
        let list = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = list.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid })
        else { throw Failure.lost }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        // The child's title bar can still be resizing after enumeration.
        // Wait only before the first reference frame. Any later move fails.
        var candidate = try live.check(nil)
        var stableReads = 0
        for _ in 0..<12 {
            try await Task.sleep(for: .milliseconds(80))
            let current = try live.check(nil)
            stableReads = current == candidate ? stableReads + 1 : 0
            candidate = current
            if stableReads == 3 { break }
        }
        guard stableReads == 3 else { throw Failure.moved }
        let rect = candidate
        func capture(_ previous: Capture? = nil, click: Bool = false) async throws -> Capture {
            try await live.observeFrame(filter: filter, geometry: rect, after: previous?.fingerprint, click: click)
        }
        let before = try await capture()
        try before.png.write(to: URL(fileURLWithPath: "before.png"))
        guard let overlay = CursorOverlay(geometry: rect, enabled: true, backgroundWindow: identity) else { throw Failure.lost }
        cursor = overlay
        defer { overlay.hide() }
        let controls = Interaction()
        let bar = controls.bar
        var interruptions = 0, stops = 0
        controls.inputs.onConflict = { interruptions += 1; controls.pause(takenOver: true) }
        controls.onStop = { stops += 1 }
        bar.onPause = { controls.pause(takenOver: false); overlay.hide() }
        bar.onResume = { controls.resume() }
        try controls.start(live)
        defer { controls.close() }
        let cover = NSPanel(contentRect: rect.panelFrame(mainHeight: CGDisplayBounds(CGMainDisplayID()).height),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        cover.hidesOnDeactivate = false
        cover.animationBehavior = .none
        cover.isReleasedWhenClosed = false
        cover.ignoresMouseEvents = true
        cover.orderFrontRegardless()
        defer { cover.close() }
        try await Task.sleep(for: .milliseconds(120))
        let covered = try await capture()
        try check(covered.occluded && covered.png == before.png, "covered first frame contains only the target")
        try covered.png.write(to: URL(fileURLWithPath: "covered.png"))
        try check(overlay.windowID == nil && !bar.isVisible && !controls.paused, "covered first frame is read-only without handoff")
        do {
            try live.verifyForInput(rect, keyboard: false, held: false)
            throw CheckFailed(reason: "covered click accepted")
        } catch Failure.occluded { print("PASS covered click refused") }
        var independent = live
        independent.sessionFeedback = true
        do {
            _ = try await independent.observeFrame(filter: filter, geometry: rect, caption: "Test")
            throw CheckFailed(reason: "covered caption reported as shown")
        } catch Failure.occluded { print("PASS covered caption refused without making the session read-only") }
        let hidden = try await independent.observeFrame(filter: filter, geometry: rect)
        try check(hidden.overlayHidden && !hidden.occluded && hidden.png == before.png,
                  "covered desktop session keeps an isolated actionable frame")
        let routed = Events(window: independent, geometry: rect, monitor: monitor)
        let hiddenClick = Input(action: "click", x: rect.x + 110, y: rect.rect.maxY - 85)
        for action in [hiddenClick, Input(action: "type", text: "Z")] {
            let dispatch = DispatchInput(release: routed.release)
            independent.backgroundFocus.willSend(action)
            try await dispatch.run(action, expected: rect, mode: .background, verify: {
                try independent.verifyForInput(rect, keyboard: $0, held: dispatch.held != nil)
            }, hitTest: independent.hitTest, post: { try routed.post($0, dragging: false) },
               approach: independent.approachForInput)
            independent.backgroundFocus.didSend(action, in: rect)
            let current = try await independent.observeFrame(filter: filter, geometry: rect)
            try check(current.overlayHidden && overlay.windowID == nil && !bar.isVisible,
                      "no overlay crosses the covering window during " + action.action)
        }
        try await Task.sleep(for: .milliseconds(100))
        let probe = try String(contentsOfFile: "covered.state", encoding: .utf8)
        try check(probe == "clicks=1 keys=1", "covered child receives one click and one key")
        try check(NSWorkspace.shared.frontmostApplication?.processIdentifier == initialFront, "covered input preserves foreground")
        try check(initialPointer == NSEvent.mouseLocation, "covered input preserves the hardware pointer")
        independent.backgroundFocus.reset()
        let reveal = Task { @MainActor in
            try await Task.sleep(for: .milliseconds(100))
            cover.orderOut(nil)
        }
        let restored = try await capture()
        try await reveal.value
        if restored.occluded || restored.png != before.png {
            let rows = try Window.visible().prefix { $0.id == id }.filter { $0.alpha > 0 && $0.rect.intersects(rect.rect) }
            print("Recovery", restored.occluded, "matches", restored.png == before.png, "cover visible", cover.isVisible,
                  "intersections", rows.map { [$0.layer, $0.pid == getpid() ? 1 : 0,
                  Int($0.rect.intersection(rect.rect).width), Int($0.rect.intersection(rect.rect).height)] })
        }
        try check(!restored.occluded && restored.png == before.png && !controls.paused, "transient cover recovered automatically")
        guard let panelID = overlay.windowID,
              let panel = app.windows.first(where: { $0.windowNumber == Int(panelID) }),
              let content = panel.contentView else { throw Failure.occluded }
        if !content.subviews.contains(where: { $0 is ControlBadge && !$0.isHidden }) {
            print("Feedback panel", panel.frame.size, "visible", panel.isVisible, "badges",
                  content.subviews.compactMap { ($0 as? ControlBadge).map { [$0.compactBar, $0.isHidden] } })
        }
        try check(panel.ignoresMouseEvents && !panel.canBecomeKey &&
                  content.subviews.contains { $0 is ControlBadge && !$0.isHidden }, "visible badge and click-through overlay")
        try check(try outlinedPanel(overlay).frame == cover.frame, "outline matches the target frame")
        let full = cover.frame
        cover.setFrame(full.offsetBy(dx: full.width / 2, dy: 0), display: true)
        cover.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(80))
        let rows = try Window.visible()
        guard let coverIndex = rows.firstIndex(where: { $0.id == cover.windowNumber }),
              let panelIndex = rows.firstIndex(where: { $0.id == panelID }) else { throw Failure.occluded }
        try check(coverIndex < panelIndex && overlay.review(rows) && panel.frame == full,
                  "partial cover stays above the outline without redrawing it around the exposed region")
        cover.orderOut(nil)
        cover.setFrame(full, display: false)
        overlay.controls = bar
        controls.place(live, rect, overlay)
        try check(bar.isVisible && !bar.canBecomeKey && !bar.canBecomeMain && !bar.isKeyWindow,
                  "non-activating native control strip")
        try check(try await capture().png == before.png, "single-window image excludes overlay and controls")
        try await verifyFeedback(overlay, rect, content, live, before, filter)
        func press(_ label: String, in panel: ControlBar? = nil) throws {
            let buttons = (panel ?? bar).contentView?.subviews.compactMap { $0 as? NSButton } ?? []
            guard let button = buttons.first(where: { !$0.isHidden && $0.accessibilityLabel() == label }) else {
                throw CheckFailed(reason: "missing native control")
            }
            button.performClick(nil)
        }
        func saveBar(_ name: String) throws {
            guard let view = bar.contentView, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)
            else { throw Failure.capture }
            view.cacheDisplay(in: view.bounds, to: rep)
            guard let data = rep.representation(using: .png, properties: [:]) else { throw Failure.capture }
            try data.write(to: URL(fileURLWithPath: name + ".png"))
        }
        controls.working("capture", activity: "search_music")
        try check(bar.state == .working("正在搜索歌曲"), "local search activity")
        try saveBar("working")
        try await overlay.display(.init(action: "answer", text: "可清理 12 GB"))
        let shown = overlay.answer
        try press("暂停操控")
        try check(shown?.isVisible == false && overlay.answer == nil, "pause removes the answer and its hit surface")
        try check(controls.paused && bar.state == .paused(takenOver: false), "native pause")
        try check(!panel.isVisible && overlay.windowID == nil, "pause clears outline")
        try press("继续操控")
        try check(!controls.paused && !bar.isKeyWindow, "native continue without stealing focus")
        _ = try await capture()
        let resumedPanel = try outlinedPanel(overlay)
        guard let root = resumedPanel.contentView?.layer else { throw Failure.occluded }
        try check(resumedPanel !== panel && resumedPanel.frame == full, "fresh observation restores one outline")
        let indication = Input(action: "preview", x: rect.x + 185, y: rect.y + 120)
        try await controls.present(indication, cursor: overlay, window: live, geometry: rect)
        try check(try String(contentsOfFile: "target.state", encoding: .utf8).hasPrefix("clicks=0 "),
                  "preview sent no input")
        let click = Input(action: "click", x: rect.x + 185, y: rect.y + 120)
        controls.didSend(click, independently: true)
        let offer = try await controls.prepareDirect(click, window: live, geometry: rect, cursor: overlay)
        try saveBar("request")
        try check(offer.canGuide && bar.state == .awaitingApproval, "control strip waits for the ActSpace conversation")
        let buttons = bar.contentView?.subviews.compactMap { ($0 as? NSButton)?.accessibilityLabel() }
        try check(buttons == ["暂停操控", "停止操控"], "no approval buttons on the target")
        let guide = Task { @MainActor in
            for _ in 0..<100 {
                if bar.state == .working("请点击紫色光标处") {
                    controls.inputs.onInput(CGPoint(x: rect.x + 185, y: rect.y + 120))
                    return
                }
                try await Task.sleep(for: .milliseconds(20))
            }
            throw CheckFailed(reason: "guidance did not start")
        }
        let route = try await controls.commitDirect(click, ticket: offer.ticket, choice: "guide",
                                                    window: live, geometry: rect, cursor: overlay) { _ in }
        try await guide.value
        try check(route == nil && !controls.inputs.direct, "native guidance selected with simulated user click")
        try check(try String(contentsOfFile: "target.state", encoding: .utf8).hasPrefix("clicks=0 "),
                  "guidance sent no input")
        controls.working("capture")
        let shapes = root.sublayers?.compactMap { $0 as? CAShapeLayer } ?? []
        guard let pointer = shapes.first(where: { $0.fillColor != nil }) else { throw Failure.lost }
        let start = pointer.position, end = CGPoint(x: 380, y: 85)
        var positions = Set<CGPoint>()
        var trail = false, ripple = false, moved = false, lostFocus = false
        var trace = "elapsed_ms,local_x,local_y,trail,ripple\n"
        let startTime = CACurrentMediaTime()
        func elapsed() -> Int { Int((CACurrentMediaTime() - startTime) * 1000) }
        defer { try? trace.write(toFile: "cursor.csv", atomically: true, encoding: .utf8) }
        let sampling = Task { @MainActor in
            while !Task.isCancelled {
                let p = pointer.position
                if p != start && p != end { positions.insert(p) }
                let line = root.sublayers?.contains(where: { $0 is CAGradientLayer && !$0.isHidden }) == true
                let ring = overlay.motion?.effect == .click(1) && shapes.contains(where: { $0 !== pointer && !$0.isHidden })
                trail = trail || line
                ripple = ripple || ring
                trace += "\(elapsed()),\(p.x),\(p.y),\(line),\(ring)\n"
                if !moved && NSEvent.mouseLocation != initialPointer {
                    moved = true
                    print("Pointer changed at sample ms", elapsed(), "HID move count changed",
                          initialMoves != CGEventSource.counterForEventType(.hidSystemState, eventType: .mouseMoved))
                }
                if NSWorkspace.shared.frontmostApplication?.processIdentifier != initialFront { lostFocus = true }
                try await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { sampling.cancel() }

        let events = Events(window: live, geometry: rect, monitor: monitor)
        func send(_ input: Input) async throws {
            let dispatch = DispatchInput(release: events.release)
            live.backgroundFocus.willSend(input)
            try await dispatch.run(input, expected: rect, mode: .background, verify: {
                try live.verifyForInput(rect, keyboard: $0, held: dispatch.held != nil)
            }, hitTest: live.hitTest, post: { step in
                if step.point != nil && pointer.position != end { throw CheckFailed(reason: "posted before cursor arrived") }
                try events.post(step, dragging: false)
            }, approach: { try await overlay.approach($0) }, didPost: { overlay.posted($0, held: $1) })
            live.backgroundFocus.didSend(input, in: rect)
        }
        let type = Input(action: "type", text: "K9中")
        do { try await send(type); throw CheckFailed(reason: "unfocused type accepted") }
        catch Failure.focusRequired { print("PASS no keys before click") }
        let fresh = try await capture()
        try await send(Input(action: "click", x: rect.x + end.x, y: rect.rect.maxY - end.y))
        let sentAt = elapsed()
        let clicked = try await capture(fresh, click: true)
        try clicked.png.write(to: URL(fileURLWithPath: "clicked.png"))
        func state() throws -> String { try String(contentsOfFile: "target.state", encoding: .utf8) }
        try check(try state() == "clicks=1 hit=true page=2 keys=0 exact=false", "one target click and delayed page change")
        let stable = try await capture()
        try check(clicked.png != before.png && clicked.png == stable.png, "action returned final page")
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            try check(positions.count >= 2 && trail, "intermediate cursor positions and trail")
        } else { print("Reduced motion enabled, checking static feedback only") }
        try check(ripple && pointer.position == end, "click feedback at the hit point")
        try await send(type)
        let typed = try await capture(clicked)
        try typed.png.write(to: URL(fileURLWithPath: "typed.png"))
        try check(try state() == "clicks=1 hit=true page=2 keys=3 exact=true", "one copy of the expected text")
        try check(typed.png != clicked.png, "text visible in the target frame")
        try check(try outlinedPanel(overlay) === resumedPanel, "motion and typing keep the outline on the same panel")
        try saveOutlinePreview(typed.png, root: root)
        try check(interruptions == 0 && !controls.paused, "agent input does not trigger takeover")
        let hit = CGPoint(x: rect.x + end.x, y: rect.rect.maxY - end.y)
        controls.inputs.receive(.keyDown, at: hit, target: Int64(getpid()), window: live)
        try check(!controls.paused, "simulated typing outside target does not interrupt")
        controls.inputs.receive(.leftMouseDown, at: hit, target: Int64(pid), window: live)
        controls.inputs.receive(.leftMouseUp, at: hit, target: Int64(pid), window: live)
        try check(controls.changed && !controls.paused && interruptions == 0, "looking at target invalidates frame without pause")
        do {
            try live.backgroundFocus.requireClick(in: rect)
            throw CheckFailed(reason: "stale keyboard focus after watching click")
        } catch Failure.focusRequired { print("PASS looking click clears focus evidence") }
        controls.beginObservation()
        _ = try await capture()
        try check(!controls.changed && !controls.paused, "fresh frame after looking requires no resume")
        controls.inputs.delivering = { true }
        controls.inputs.receive(.keyDown, at: hit, target: Int64(pid), window: live)
        controls.inputs.delivering = { false }
        try saveBar("conflict")
        try check(controls.paused && interruptions == 1 && bar.state == .paused(takenOver: true),
                  "simulated overlapping target input pauses and shows continue")
        try press("继续操控")
        try check(!controls.paused, "resume from conflict")
        cover.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(120))
        do { try await send(type); throw CheckFailed(reason: "covered type accepted") }
        catch Failure.occluded { print("PASS fully covered target refused") }
        let blocked = try await capture()
        try check(blocked.occluded && !controls.paused && !bar.isVisible, "second cover still allows observation")
        try check(!resumedPanel.isVisible && overlay.windowID == nil, "full cover removes the outline")
        cover.orderOut(nil)
        let uncovered = try await capture()
        try check(!uncovered.occluded && overlay.windowID != nil && bar.isVisible, "feedback returns on the same window")
        try check(bar.contentView?.subviews.contains { ($0 as? NSImageView)?.image != nil && !$0.isHidden } == true,
                  "restored compact control strip shows the computer icon")
        do {
            try await send(type)
            throw CheckFailed(reason: "stale click reused after occlusion")
        } catch Failure.focusRequired { print("PASS fresh focus required after occlusion") }
        try await Task.sleep(for: .milliseconds(100))
        try check(try state() == "clicks=1 hit=true page=2 keys=3 exact=true", "no replay or stray events")
        try check(!lostFocus && initialFront != nil, "foreground process unchanged during sampling")
        try check(!moved, "hardware cursor unchanged during sampling")
        let geometry = ["width": Int(rect.width), "height": Int(rect.height), "sent": sentAt]
        try JSONEncoder().encode(geometry).write(to: URL(fileURLWithPath: "geometry.json"))
        let lastPanel = try outlinedPanel(overlay)
        overlay.hide()
        try press("停止操控")
        try check(stops == 1, "stop dispatched once")
        controls.close()
        try check(overlay.windowID == nil && !panel.isVisible && !lastPanel.isVisible && !bar.isVisible, "feedback cleaned up")

        // Start with the original foreground process still active. The
        // approved handoff may activate only the isolated child.
        sampling.cancel()
        cover.orderOut(nil)
        cursor = nil
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == initialFront,
              NSEvent.mouseLocation == initialPointer, target.processIdentifier == child.processIdentifier,
              child.isRunning else { throw Failure.focus }
        let confirmation = Interaction()
        try confirmation.start(live)
        defer { confirmation.close() }
        confirmation.place(live, rect, nil)
        confirmation.didSend(click, independently: true)
        let stale = try await confirmation.prepareDirect(click, window: live, geometry: rect, cursor: nil)
        confirmation.pause(takenOver: true)
        confirmation.resume()
        do {
            _ = try await confirmation.commitDirect(click, ticket: stale.ticket, choice: "direct-once",
                                                    window: live, geometry: rect, cursor: nil) { _ in }
            throw CheckFailed(reason: "accepted a withdrawn decision")
        } catch Failure.invalid { print("PASS pause invalidates a prepared action") }
        try check(!target.isActive && NSWorkspace.shared.frontmostApplication?.processIdentifier == initialFront,
                  "direct handoff starts from a background target")
        let pendingFrame = try await capture()
        guard let baseline = pendingFrame.fingerprint else { throw Failure.capture }
        try pendingFrame.png.write(to: URL(fileURLWithPath: "approval-before.png"))
        let visible = CursorOverlay(geometry: rect, enabled: true, backgroundWindow: identity)
        cursor = visible
        visible?.controls = confirmation.bar
        defer { visible?.hide() }
        try visible?.observe(caption: nil)
        confirmation.didSend(click, independently: true)
        let pending = try await confirmation.prepareDirect(click, window: live, geometry: rect, cursor: visible)
        try check(pending.canGuide && visible?.windowID != nil, "direct handoff shows the independent cursor")
        var verifiedBefore = false
        var verifiedAfter = false
        var stopped = false
        confirmation.onStop = { stopped = true }
        let approvalTimestamp = ProcessInfo.processInfo.systemUptime
        let approved = try await confirmation.commitDirect(click, ticket: pending.ticket, choice: "direct-once",
                                                           window: live, geometry: rect, cursor: visible) { afterActivation in
            if !afterActivation {
                let frame = try await Capture.sampleFrame(filter: filter, geometry: rect) { _ = try live.checkForObservation(rect) }
                try check(!target.isActive && baseline.matchesApproval(frame.fingerprint, action: click, geometry: rect),
                          "direct approval checks the original frame before activation")
                verifiedBefore = true
                return
            }
            confirmation.inputs.receive(.leftMouseDown, at: hit, target: Int64(getpid()), window: live,
                                        timestamp: approvalTimestamp)
            try check(!stopped, "delayed approval event does not trigger emergency stop")
            let frame = try await Capture.take(filter: filter, geometry: rect) { _ = try live.check(rect) }
            guard let current = frame.fingerprint else { throw Failure.capture }
            try frame.png.write(to: URL(fileURLWithPath: "approval-after.png"))
            try check(baseline.matchesApproval(current, action: click, geometry: rect, afterActivation: afterActivation),
                      "direct approval still targets the same control")
            verifiedAfter = true
        }
        try check(verifiedBefore && verifiedAfter && approved?.mode == .foreground && target.isActive &&
                  NSWorkspace.shared.frontmostApplication == target,
                  "direct handoff activates and rechecks the target")
        guard let approved else { throw Failure.invalid }
        let proposed = CGPoint(x: rect.x + 185, y: rect.y + 120)
        do {
            _ = try approved.check(rect)
            try approved.hitTest(proposed)
        } catch {
            let windows = try Window.visible()
            let front = windows.prefix { $0.id != id }.filter { $0.layer == 0 && $0.alpha > 0 }
            let modifiers: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn]
            let pressed = [CGMouseButton.left, .right, .center].contains {
                CGEventSource.buttonState(.hidSystemState, button: $0)
            }
            print("Physical modifier held", !CGEventSource.flagsState(.hidSystemState).intersection(modifiers).isEmpty,
                  "button held", pressed, "control confirmed", approved.controls === confirmation.bar,
                  "overlaps", front.filter { $0.pid != getpid() && $0.rect.intersects(rect.rect) }.count)
            print("Target active", target.isActive, "front", NSWorkspace.shared.frontmostApplication == target,
                  "hit", approved.receivesPointer(at: proposed), "other normal windows above",
                  front.filter { $0.pid != getpid() && $0.pid != pid }.count,
                  "fixture siblings", windows.filter { $0.pid == pid && $0.id != id }.count,
                  "own panels above", front.filter { $0.pid == getpid() }.map { $0.id == confirmation.bar.visibleID })
            throw error
        }
        print("PASS direct route verifies the foreground target and hit without sending")
        // The desktop may be in use. Exercise the real preflight in both
        // cases, separately from window identity and hit testing above.
        let available = LiveWindow.systemInputAvailable(held: false)
        do {
            try approved.verifyForInput(rect, keyboard: false, held: false)
            try check(available, "direct input preflight allowed only with free modifiers and buttons")
        } catch Failure.focus where !available {
            try check(!LiveWindow.systemInputAvailable(held: false), "direct input refused while physical controls held")
            print("NOT COVERED idle hardware preflight on this run")
        }
        try check(!stopped, "no intervention before direct dispatch")
        confirmation.inputs.receive(.mouseMoved, at: hit, target: Int64(pid), window: live)
        try check(stopped, "simulated mouse motion stops direct route before dispatch")
        confirmation.inputs.disarmDirect()
        try check(target.isActive && NSWorkspace.shared.frontmostApplication == target, "fixture brought to front")
        let front = try await capture()
        try check(!front.png.isEmpty && target.isActive, "first independent observation works in front")
        do {
            _ = try await confirmation.commitDirect(click, ticket: pending.ticket, choice: "direct-once", window: live, geometry: rect, cursor: nil) { _ in }
            throw CheckFailed(reason: "reused direct consent")
        } catch Failure.invalid { print("PASS one-use consent cannot be reused") }
        visible?.hide()
        cursor = nil
        confirmation.place(live, rect, nil)
        confirmation.didSend(click, independently: true)
        let changed = try await confirmation.prepareDirect(click, window: live, geometry: rect, cursor: nil)
        do {
            _ = try await confirmation.commitDirect(click, ticket: changed.ticket, choice: "direct-once",
                                                     window: live, geometry: rect, cursor: nil) { _ in throw Failure.stale }
            throw CheckFailed(reason: "stale frame accepted")
        } catch Failure.stale {
            try check(!confirmation.inputs.direct, "changed target cancels direct input monitoring")
        }
        confirmation.close()
        func switchToDriver() async throws {
            app.activate(ignoringOtherApps: true)
            for _ in 0..<25 {
                if NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid() { return }
                try await Task.sleep(for: .milliseconds(40))
            }
            throw Failure.focus
        }
        try await switchToDriver()
        try await independent.bringToFront()
        try check(independent.isFront && independent.mode == .background, "one-shot presentation keeps independent input")
        try await verifyPermissionGuide(target, expectReturn: false)
        try await switchToDriver()
        _ = try await independent.observeFrame(filter: filter, geometry: rect)
        try check(!independent.isFront && NSEvent.mouseLocation == initialPointer, "observation after switching away never raises target")
        try check(try state() == "clicks=1 hit=true page=2 keys=3 exact=true", "activation sends no input")
        try await verifyOutlineSwitch(from: overlay)
    }

    // Exercise the production panel against our own window, without touching TCC.
    private static func verifyPermissionGuide(_ target: NSRunningApplication, expectReturn: Bool) async throws {
        let guide = PermissionGuide(url: Bundle.main.bundleURL, permission: .screenRecording)
        let page = PermissionPage(permission: .screenRecording, openedNewSettings: true)
        var sawGuide = false
        var probes = 0
        await guide.run(page, settings: target, returnTo: .current) {
            probes += 1
            if guide.isVisible { sawGuide = true }
            return sawGuide || probes >= 6
        }
        try check(sawGuide && probes >= 2, "native permission guide followed the isolated window before simulated grant")
        try check(!guide.isVisible, "grant closed the native guide")
        try await Task.sleep(for: .milliseconds(500))
        if expectReturn {
            try check(!guide.isVisible && target.isHidden && NSRunningApplication.current.isActive,
                      "grant on the isolated permission page hides its window and returns focus to the driver")
        } else {
            try check(!guide.isVisible && !target.isHidden && target.isActive,
                      "grant on an unrelated page keeps its window and focus")
        }
    }

    // Never launch, capture, bind, or send input to a real browser.
    private static func verifyRunningBrowser() throws {
        let bundle = "com.google.Chrome"
        let candidates = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
        guard !candidates.isEmpty else {
            print("NOT COVERED Chrome is not running")
            return
        }
        for browser in candidates {
            guard let url = browser.bundleURL else { throw Failure.lost }
            let pid = browser.processIdentifier
            let generation = try ProcessGeneration.current(pid)
            let disk = try ApplicationSignature.installed(at: url)
            let running = try ApplicationSignature.verified(pid: pid)
            let expected = try disk.applicationId(bundle: bundle, executableURL: browser.executableURL)
            let actual = try running.applicationId(bundle: bundle, executableURL: browser.executableURL)
            let other = ApplicationSignature(identifier: disk.identifier, signer: "team-OTHER12345", executable: disk.executable)
            try check(disk.matchesRunningProcess(pid) && !other.matchesRunningProcess(pid), "Chrome signing team and identifier")
            let sameProcess = try ProcessGeneration.current(pid) == generation
            try check(actual == expected && sameProcess && !browser.isTerminated, "Chrome remains eligible across an update")
        }
    }
}

extension LiveRegression {
    private static func outlinedPanel(_ overlay: CursorOverlay) throws -> NSWindow {
        guard let id = overlay.windowID, let panel = NSApp.windows.first(where: { $0.windowNumber == id }),
              let root = panel.contentView?.layer, panel.isVisible, panel.ignoresMouseEvents,
              let outlines = root.sublayers?.filter({ $0.name == "windowOutline" }),
              outlines.count == 1, let outline = outlines.first, !outline.isHidden,
              outline.opacity == 1, outline.frame == root.bounds, outline.borderWidth == 1.5,
              outline.borderColor == CGColor(srgbRed: 151/255, green: 104/255, blue: 239/255, alpha: 0.82)
        else { throw CheckFailed(reason: "missing or invalid outline") }
        return panel
    }

    // Diagnostic composite only. The actual single-window PNG must stay unchanged.
    private static func saveOutlinePreview(_ png: Data, root: CALayer) throws {
        guard let base = NSBitmapImageRep(data: png)?.cgImage,
              let context = CGContext(data: nil, width: base.width, height: base.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.capture }
        context.scaleBy(x: CGFloat(base.width) / root.bounds.width, y: CGFloat(base.height) / root.bounds.height)
        context.draw(base, in: root.bounds)
        root.render(in: context)
        guard let image = context.makeImage(),
              let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
        else { throw Failure.capture }
        try data.write(to: URL(fileURLWithPath: "outline.png"))
    }

    // A second independent child with different bounds. No input to either window.
    private static func verifyOutlineSwitch(from first: CursorOverlay) async throws {
        try first.observe(caption: nil)
        let previous = try outlinedPanel(first)
        try await Task.sleep(for: .milliseconds(850))
        let resting = try outlinedPanel(first)
        guard let outline = resting.contentView?.layer?.sublayers?.first(where: { $0.name == "windowOutline" })
        else { throw Failure.occluded }
        try check(previous === resting && outline.animationKeys() == nil, "idle outline stays visible without a looping animation")
        await withCheckedContinuation { continuation in
            first.finish { continuation.resume() }
        }
        try check(!previous.isVisible && first.windowID == nil, "previous outline gone before switching targets")
        let (child, number) = try launchTarget(secondary: true)
        defer { if child.isRunning { child.terminate(); child.waitUntilExit() } }
        let id = WindowIdentity(id: number, pid: child.processIdentifier)
        // WindowServer can publish a temporary title bar size before layout settles.
        var candidate: CGRect?
        var matches = 0
        for _ in 0..<20 {
            try await Task.sleep(for: .milliseconds(60))
            let frame = try Window.visible().first(where: { $0.id == number && $0.pid == id.pid })?.rect
            matches = frame != nil && frame == candidate ? matches + 1 : 0
            candidate = frame
            if matches == 3 { break }
        }
        guard let candidate, matches == 3 else { throw CheckFailed(reason: "second fixture window did not settle") }
        let rect = try Geometry(candidate)
        guard let second = CursorOverlay(geometry: rect, enabled: true, backgroundWindow: id) else { throw Failure.lost }
        defer { second.hide() }
        try second.observe(caption: nil)
        let active = try outlinedPanel(second)
        let expected = rect.panelFrame(mainHeight: CGDisplayBounds(CGMainDisplayID()).height)
        try check(active.frame == expected && active.frame.size != previous.frame.size && !previous.isVisible,
                  "only the second target has a matching outline")
        second.hide()
        guard let fixture = NSRunningApplication(processIdentifier: child.processIdentifier) else { throw Failure.lost }
        // The macOS application switcher needs a normal app to return to.
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let origin = NSWindow(contentRect: CGRect(x: 96, y: 96, width: 350, height: 140),
                              styleMask: [.titled], backing: .buffered, defer: false)
        origin.title = "ActSpace · 隔离返回测试"
        origin.makeKeyAndOrderFront(nil)
        defer { origin.orderOut(nil) }
        app.activate(ignoringOtherApps: true)
        for _ in 0..<25 where !app.isActive { try await Task.sleep(for: .milliseconds(40)) }
        try check(app.isActive, "permission request starts in the isolated caller")
        fixture.activate(options: [])
        try await verifyPermissionGuide(fixture, expectReturn: true)
    }
}
