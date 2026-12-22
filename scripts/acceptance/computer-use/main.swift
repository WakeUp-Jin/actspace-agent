import AppKit

@MainActor
final class Fixture: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let role: String
    let state: Scenario
    let background: Bool
    var window: FixtureWindow?
    var sibling: FixtureWindow?
    var generation = 0
    var pulse = 0
    let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
    var available: CGRect { NSScreen.screens[0].visibleFrame }

    init(role: String, history: Bool, background: Bool) {
        self.role = role
        self.background = background
        self.state = Scenario(history: history)
    }

    var primary: CGRect {
        let screen = available
        let width = min(880, max(600, screen.width - 220))
        let height = min(610, screen.height - 42)
        return CGRect(x: screen.minX + 10, y: screen.midY - height / 2,
                      width: width, height: height).integral
    }

    var neighbor: CGRect {
        let x = primary.maxX + 28
        let y = role == "B" ? primary.minY + 10 : primary.maxY - 210
        return CGRect(x: x, y: y, width: min(295, max(144, available.maxX - x - 10)), height: 200)
    }

    func make(_ name: String, frame: CGRect, state: Scenario) -> FixtureWindow {
        let window = FixtureWindow(contentRect: NSWindow.contentRect(forFrameRect: frame, styleMask: style),
                                   styleMask: style, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.title = name == "A" ? "ActSpace Fixture A · 单窗口视觉操作 · " + String(repeating: "长标题验证  ", count: 13)
                                    : "Fixture \(name)"
        window.contentView = Board(role: name, scenario: state, background: background)
        if background { window.animationBehavior = .none }
        window.initialFirstResponder = window.board
        window.acceptsMouseMovedEvents = true
        window.delegate = self
        return window
    }

    func present(_ target: FixtureWindow) {
        if background {
            target.order(.below, relativeTo: 0)
            target.display()
            return
        }
        if target.isMiniaturized { target.deminiaturize(nil) }
        target.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    func create() {
        generation += 1
        let created = make(role, frame: role == "A" ? primary : neighbor, state: state)
        window = created
        present(created)
        created.board.report("ready", ["generation": generation])
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if background && (NSApp.isActive || NSApp.activationPolicy() != .accessory) { exit(1) }
        create()
        DispatchQueue.global(qos: .userInitiated).async {
            while let command = readLine() {
                DispatchQueue.main.sync { self.receive(command) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationDidBecomeActive(_ notification: Notification) {
        if background { window?.board.report("activated") }
    }

    func applicationDidResignActive(_ notification: Notification) {
        if background { window?.board.report("deactivated") }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if background { window?.board.report("terminating") }
    }

    func changed(_ notification: Notification, _ event: String) {
        guard let target = notification.object as? FixtureWindow, target.contentView is Board else { return }
        target.board.report(event, ["generation": generation])
    }

    func windowDidBecomeKey(_ notification: Notification) { changed(notification, "becameKey") }
    func windowDidResignKey(_ notification: Notification) { changed(notification, "resignedKey") }
    func windowDidMove(_ notification: Notification) { changed(notification, "moved") }
    func windowDidResize(_ notification: Notification) { changed(notification, "resized") }
    func windowDidMiniaturize(_ notification: Notification) { changed(notification, "minimized") }
    func windowDidDeminiaturize(_ notification: Notification) { changed(notification, "restored") }
    func windowWillClose(_ notification: Notification) {
        changed(notification, "closing")
        if notification.object as? FixtureWindow === sibling { sibling = nil }
        if notification.object as? FixtureWindow === window { window = nil }
    }

    func receive(_ command: String) {
        if command == "quit" { NSApp.terminate(nil); return }
        if command == "rebuild" && role == "A" {
            sibling?.close()
            window?.close()
            state.calibration = false
            state.nextRound()
            create()
            return
        }
        guard let window else {
            if command == "status" { sibling?.board.report("status") }
            if command == "unsibling" { sibling?.close() }
            return
        }
        let board = window.board
        switch command {
        case "status":
            sibling?.board.report("status")
        case "baseline" where background:
            window.board.resetBaseline()
            sibling?.board.resetBaseline()
            sibling?.board.report("baseline")
        case "accept-first", "default-first", "native-button":
            guard background, role == "A", let probe = Board.ClickProbe(rawValue: command),
                  !state.calibration || probe != .button
            else { board.report("rejected"); return }
            board.setClickProbe(probe)
        case "front" where !background:
            present(window)
        case "restore":
            pulse += 1
            if !background { window.level = .normal }
            state.calibration = false
            window.setFrame(role == "A" ? primary : neighbor, display: true)
            if !background { present(window) }
        case "cover" where role == "B", "pulse" where role == "B":
            pulse += 1
            let current = pulse
            if !background { window.level = .floating }
            window.setFrame(primary, display: true)
            if !background { window.orderFrontRegardless() }
            if command == "pulse" {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    if current == self.pulse { self.receive("away") }
                }
            }
        case "partial" where role == "B" && background:
            pulse += 1
            let half = primary.divided(atDistance: primary.width / 2, from: .maxXEdge).slice
            window.setFrame(half, display: true)
        case "away" where role == "B":
            pulse += 1
            if !background { window.level = .normal }
            window.setFrame(neighbor, display: true)
        case "sibling" where role == "A":
            if sibling == nil { sibling = make("A2", frame: neighbor, state: Scenario(history: false)) }
            present(sibling!)
            sibling?.board.report("opened")
        case "unsibling" where role == "A":
            sibling?.close()
            if !background { present(window) }
        case "move":
            window.setFrame(primary.offsetBy(dx: 16, dy: 12), display: true)
        case "resize":
            window.setFrame(primary.insetBy(dx: 34, dy: 26), display: true)
        case "minimize" where !background:
            window.miniaturize(nil)
        case "close":
            window.close()
            return
        case "next" where role == "A":
            window.makeFirstResponder(board)
            board.field.stringValue = ""
            state.nextRound()
        case "advance" where role == "A":
            state.advance()
        case "hide" where role == "A":
            state.hide()
        case "inject" where role == "A":
            state.injection.toggle()
        case "calibrate" where role == "A":
            board.setClickProbe(.system)
            state.hide()
            state.calibration = true
            window.makeFirstResponder(board)
            window.setFrame(available.insetBy(dx: 12, dy: 12), display: true)
            present(window)
        default:
            board.report("rejected")
            return
        }
        if command != "status" && command != "baseline" {
            board.refresh()
            window.displayIfNeeded()
        }
        board.report(command, ["generation": generation])
    }
}

// Only the two explicit app modes may initialize AppKit. Tests never touch NSApplication.
let arguments = Array(CommandLine.arguments.dropFirst())
let accessory = Bundle.main.object(forInfoDictionaryKey: "LSUIElement") as? Bool ?? false
if arguments.first == "--self-test" {
    if arguments.count > 1 {
        guard arguments == ["--self-test", accessory ? "accessory" : "regular"] else { exit(1) }
        print("Bundle policy check passed: \(accessory ? "accessory" : "regular")")
    }
    selfTest()
    exit(0)
}
if arguments.first == "--self-test-pipes" {
    guard arguments.count == 2, connectBackgroundPipes("test", arguments[1]), readLine() == "ping" else { exit(1) }
    print("pong")
    exit(0)
}
let background = arguments.dropLast().last == "--background"
let options = Array(arguments.dropLast(background ? 2 : 0))
guard options == ["A"] || options == ["A", "--history"] || options == ["B"],
      background == accessory, !background || connectBackgroundPipes(options[0], arguments.last!) else { exit(64) }
MainActor.assumeIsolated {
    let fixture = Fixture(role: options[0], history: options.contains("--history"), background: background)
    let app = NSApplication.shared
    if !background { app.setActivationPolicy(.regular) }
    app.delegate = fixture
    withExtendedLifetime(fixture) { app.run() }
}
