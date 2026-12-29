import AppKit
import Testing
@testable import ActSpaceComputerUse

@MainActor
struct VisibleControlTests {
    let frame = CGRect(x: 20, y: 30, width: 600, height: 400)

    @Test func glidePrecedesClickAndWindowIsCheckedAgain() async throws {
        let dispatch = DispatchInput { _ in Issue.record("An unposted click cannot be released") }
        var sequence: [String] = []
        let geometry = try Geometry(frame)
        do {
            try await dispatch.run(Input(action: "click", x: 90, y: 70), expected: geometry, mode: .background,
                verify: { _ in
                    sequence.append("check")
                    if sequence.contains("glide") { throw Failure.moved }
                }, hitTest: { _ in }, post: { _ in sequence.append("post") },
                approach: { point in
                    #expect(point == CGPoint(x: 90, y: 70))
                    sequence.append("glide")
                })
            Issue.record("Moved target must block the click")
        } catch Failure.moved {}
        #expect(sequence == ["check", "glide", "check"])
        #expect(dispatch.delivery == .notSent && dispatch.held == nil)
    }

    @Test func stationaryTipOutlastsRippleAndLongDistancesRemainTrackable() throws {
        let geometry = try Geometry(frame)
        let first = try #require(CursorMotion(previous: nil, step: .move(frame.origin), held: false,
                                              geometry: geometry, now: 0, reduced: false))
        let end = CGPoint(x: 610, y: 420)
        let glide = try #require(CursorMotion(previous: first, step: .move(end), held: false,
                                              geometry: geometry, now: 1, reduced: false))
        #expect(glide.duration > 0.3 && glide.duration <= 0.4)
        let click = try #require(CursorMotion(previous: glide, step: .press(end, false, 1), held: false,
                                              geometry: geometry, now: 2, reduced: false))
        let canvas = CursorCanvas(size: frame.size, scale: 2)
        canvas.draw(click, at: 10, persistent: true)
        #expect(canvas.root.opacity == 1 && canvas.pointer.position == click.target)
        #expect(canvas.rings.allSatisfy { $0.isHidden })
    }

    @Test func partialCoverAndMultipleCoversUseOnlyExposedArea() throws {
        let identity = WindowIdentity(id: 1, pid: 120)
        let target = Window(id: 1, pid: 120, layer: 0, rect: frame, alpha: 1)
        let panel = Window(id: 2, pid: getpid(), layer: 0, rect: frame, alpha: 1)
        let left = Window(id: 3, pid: 122, layer: 0, rect: frame.offsetBy(dx: -300, dy: 0), alpha: 1)
        let right = Window(id: 4, pid: 123, layer: 0, rect: frame.offsetBy(dx: 300, dy: 0), alpha: 1)
        let geometry = try Geometry(frame)
        func area(_ windows: [Window]) -> CGRect? {
            identity.feedbackArea(windows: windows, geometry: geometry, panel: 2, screens: [frame],
                isDockSurface: { _, _ in false }, isBadge: { _, _ in false })
        }
        #expect(area([left, panel, target]) == CGRect(x: 320, y: 30, width: 300, height: 400))
        #expect(area([left, right, panel, target]) == nil)
        #expect(area([panel, left, target]) == nil)
        let sliver = Window(id: 5, pid: 124, layer: 0, rect: frame.offsetBy(dx: 10, dy: 0), alpha: 1)
        #expect(area([sliver, panel, target]) == nil)
    }

    @Test func badgeStaysInVisibleAreaAndCollapsesAfterMessage() {
        let badge = ControlBadge(frame: .zero)
        badge.place(in: frame)
        let icon = badge.frame
        badge.show("已开始播放")
        #expect(frame.contains(badge.frame) && badge.frame.width > icon.width)
        badge.show(nil)
        #expect(badge.frame == icon)
        badge.place(in: CGRect(x: 1, y: 2, width: 10, height: 20))
        #expect(badge.isHidden)
    }

    @Test func guideUsesOnlyDesktopIdentityAndAvoidsSettingsIfRoom() {
        #expect(PermissionOwner.isDesktop("com.actspace.desktop"))
        #expect(PermissionOwner.isDesktop("com.actspace.desktop.dev.w1234abcd"))
        #expect(!PermissionOwner.isDesktop("com.actspace.desktop.dev.wrong"))
        #expect(!PermissionOwner.isDesktop("com.actspace.desktop.helper"))
        #expect(!PermissionOwner.isDesktop("com.example.agent"))
        let screen = CGRect(x: -1400, y: 24, width: 1400, height: 900)
        let size = CGSize(width: 354, height: 130)
        for y in [24.0, 250.0] {
            let settings = CGRect(x: -1200, y: y, width: 800, height: 600)
            let guide = PermissionGuide.placement(size: size, settings: settings, screen: screen)
            #expect(screen.contains(guide) && !settings.intersects(guide))
        }
        #expect(screen.contains(PermissionGuide.placement(size: size, settings: screen, screen: screen)))
    }
}

extension VisibleControlTests {
    @Test func singleActionPreflightRejectsHeldModifiersAndMouseButtons() {
        #expect(LiveWindow.systemInputAvailable(held: false, flags: [], pressed: { _ in false }))
        for flag in [CGEventFlags.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn] {
            #expect(!LiveWindow.systemInputAvailable(held: false, flags: flag, pressed: { _ in false }))
            #expect(!LiveWindow.systemInputAvailable(held: true, flags: flag, pressed: { _ in false }))
        }
        for button in [CGMouseButton.left, .right, .center] {
            #expect(!LiveWindow.systemInputAvailable(held: false, flags: [], pressed: { $0 == button }))
        }
    }

    @Test func watchingAndScrollingDoNotTakeOverIndependentControl() {
        for type in [NSEvent.EventType.leftMouseDown, .rightMouseDown, .leftMouseDragged, .scrollWheel, .keyDown,
                     .flagsChanged, .mouseMoved] {
            func reaction(own: Bool = false, direct: Bool = false, keys: Bool = false, pointer: Bool = false,
                          delivering: Bool = false) -> Intervention.Response {
                Intervention.response(type, own: own, direct: direct, keyDestination: keys,
                                      pointerDestination: pointer, delivering: delivering)
            }
            #expect(reaction(delivering: true) == .ignore)
            #expect(reaction(own: true, direct: true, keys: true, pointer: true) == .ignore)
            #expect(reaction(direct: true) == .stop)
            #expect(reaction(keys: true) == (type == .keyDown ? .refresh : .ignore))
            let point = type != .keyDown && type != .flagsChanged && type != .mouseMoved
            #expect(reaction(pointer: true) == (point ? .refresh : .ignore))
            #expect(reaction(keys: true, delivering: true) == (type == .keyDown ? .pause : .ignore))
            #expect(reaction(pointer: true, delivering: true) == (point ? .pause : .ignore))
        }
    }

    @Test func targetTypingOnlyBlocksOverlappingInput() throws {
        let inputs = Intervention()
        let window = LiveWindow(identity: WindowIdentity(id: 1, pid: getpid()),
                                application: NSRunningApplication.current, mode: .background)
        inputs.receive(.keyDown, at: .zero, target: Int64(getpid()), window: window, timestamp: 100)
        #expect(throws: Failure.inUse) { try inputs.verifyIdle(now: 100.1) }
        try inputs.verifyIdle(now: 101)
    }

    @Test func directApprovalIgnoresOnlyEventsFromBeforeTheDecision() {
        let inputs = Intervention()
        let window = LiveWindow(identity: WindowIdentity(id: 1, pid: getpid()),
                                application: NSRunningApplication.current, mode: .foreground)
        var stops = 0
        inputs.onInput = { _ in stops += 1 }
        inputs.armDirect(since: 100)
        for type in [NSEvent.EventType.leftMouseDown, .mouseMoved, .keyDown, .scrollWheel] {
            inputs.receive(type, at: .zero, target: 0, window: window, timestamp: 99.99)
        }
        #expect(stops == 0)
        // A new key or pointer action inside the old 180ms grace period still stops the gesture.
        for type in [NSEvent.EventType.leftMouseDown, .mouseMoved, .keyDown, .scrollWheel] {
            inputs.receive(type, at: .zero, target: 0, window: window, timestamp: 100.001)
        }
        #expect(stops == 4)
        inputs.receive(.mouseMoved, at: .zero, target: 0, window: window, timestamp: 0)
        #expect(stops == 5)
        inputs.disarmDirect()
        #expect(!inputs.direct)
        inputs.receive(.mouseMoved, at: .zero, target: 0, window: window, timestamp: 101)
        #expect(stops == 5)
    }

    @Test func floatingControlsFitNegativeScreensAndNeverBecomeKey() throws {
        let screen = CGRect(x: -1440, y: 25, width: 1440, height: 900)
        let bar = ControlBar()
        defer { bar.close() }
        #expect(!bar.canBecomeKey && !bar.canBecomeMain && !bar.ignoresMouseEvents)
        var calls: [String] = []
        bar.onPause = { calls.append("pause") }
        bar.onResume = { calls.append("resume") }
        bar.onStop = { calls.append("stop") }
        func press(_ name: String) throws {
            let buttons = bar.contentView?.subviews.compactMap { $0 as? NSButton } ?? []
            let button = try #require(buttons.first { !$0.isHidden && $0.accessibilityLabel() == name })
            #expect(button.sendAction(button.action, to: button.target))
        }
        try press("暂停操控")
        bar.update(.paused(takenOver: true))
        try press("继续操控")
        bar.update(.awaitingApproval)
        let buttons = bar.contentView?.subviews.compactMap { ($0 as? NSButton)?.accessibilityLabel() }
        #expect(buttons == ["暂停操控", "停止操控"])
        try press("暂停操控")
        for rect in [screen, CGRect(x: -600, y: 100, width: 600, height: 400)] {
            let position = ControlBar.position(bar.frame.size, target: rect, screen: screen)
            #expect(screen.contains(position))
            if rect != screen { #expect(!rect.intersects(position)) }
        }
        bar.update(.direct)
        try press("停止操控")
        #expect(calls == ["pause", "resume", "pause", "stop"])
    }
}
