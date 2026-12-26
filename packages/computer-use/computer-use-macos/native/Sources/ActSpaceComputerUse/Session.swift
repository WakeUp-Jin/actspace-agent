import AppKit
import ScreenCaptureKit

@MainActor
final class Session {
    private let identity = UUID().uuidString
    private let focus = WindowFocus()
    private var monitor: ReleaseMonitor?
    private var hotKey: EmergencyStop?
    private var picker: Picker?
    private var mode: ControlMode?
    private var window: LiveWindow?
    private var filter: SCContentFilter?
    private var observed: Geometry?
    private var canSend = false
    private var lastID = 0
    private var request: Int?
    private var operation: Task<Void, Never>?
    private var input: DispatchInput?
    private var visualCursor: Bool?
    private var cursor: CursorOverlay?
    private var stopped = false
    private var timer: Timer?
    private let writer = DispatchQueue(label: "actspace.computer-use.response")

    func receive(_ message: Request) {
        guard !stopped else { return }
        if message.op == "hideCursor", message.id == 0 {
            observed = nil
            canSend = false
            clearFeedback()
            return
        }
        if message.op == "cancel" {
            if request == message.id {
                operation?.cancel()
                input?.releaseHeld()
                clearFeedback()
                observed = nil
                canSend = false
                if operation == nil { shutdown(.cancelled) }
            }
            return
        }
        guard request == nil, message.id > lastID else { shutdown(.disconnected); return }
        lastID = message.id
        request = message.id
        if mode == nil {
            start(message)
            return
        }
        guard let window, let filter, let monitor, message.mode == nil else { shutdown(.disconnected); return }
        let previous = canSend
        canSend = false
        operation = Task {
            do {
                try Task.checkCancellation()
                switch message.op {
                case "capture":
                    if message.expected == nil {
                        clearFeedback()
                        observed = nil
                    }
                    let geometry = try await observationGeometry(window, message)
                    let image = try await Capture.take(filter: filter, geometry: geometry)
                    try Task.checkCancellation()
                    _ = try window.check(geometry)
                    if cursor == nil {
                        cursor = CursorOverlay(geometry: geometry, enabled: visualCursor,
                                               backgroundWindow: window.mode == .background ? window.identity : nil,
                                               focus: focus)
                    }
                    observed = geometry
                    canSend = true
                    finish(Response(id: message.id, identity: identity, geometry: geometry, wholeWindow: true,
                                    width: image.size.width, height: image.size.height,
                                    png: image.png.base64EncodedString()))
                case "send":
                    guard previous, let expected = message.expected, observed == expected else { throw Failure.stale }
                    guard let action = message.action else { throw Failure.invalid }
                    let events = Events(window: window, geometry: expected, monitor: monitor)
                    let dispatch = DispatchInput(release: events.release)
                    input = dispatch
                    if window.mode == .background { window.backgroundFocus.willSend(action) }
                    else { focus.willSend(action) }
                    try await dispatch.run(action, expected: expected, mode: window.mode, verify: { keyboard in
                        try window.verifyForInput(expected, keyboard: keyboard, held: dispatch.held != nil)
                    }, hitTest: window.hitTest, post: { step in
                        try events.post(step, dragging: action.action == "drag")
                    }, didPost: { step, held in
                        cursor?.posted(step, held: held)
                    })
                    if window.mode == .background { window.backgroundFocus.didSend(action, in: expected) }
                    else { focus.didSend(action, in: expected) }
                    finish(Response(id: message.id, delivery: .sent))
                default:
                    throw Failure.invalid
                }
            } catch {
                clearFeedback()
                if input?.releaseFailed == true {
                    finish(Response(id: message.id, code: .disconnected, delivery: .unknown))
                    shutdown()
                    return
                }
                let code = Task.isCancelled ? Failure.paused : (error as? Failure ?? .disconnected)
                finish(Response(id: message.id, code: code, delivery: input?.delivery ?? .notSent))
            }
        }
    }

    private func start(_ message: Request) {
        // Probes are single-use and independent of the hot key, release monitor and lease.
        if message.op == "permissions" {
            let state = SystemPermissions(request: message.request)
            finish(Response(id: message.id, accessibility: state.accessibility, screenRecording: state.screenRecording))
            shutdown()
            return
        }
        if ["resolve", "open"].contains(message.op), let application = message.application {
            operation = Task {
                do {
                    let choice: ApplicationChoice
                    if message.op == "open" {
                        guard let expected = message.applicationId else { throw Failure.invalid }
                        choice = try await ApplicationResolver.open(application, expected: expected)
                    } else {
                        choice = try await ApplicationResolver.resolve(application)
                    }
                    finish(Response(id: message.id, application: choice))
                    shutdown()
                } catch {
                    failSelection(error as? Failure ?? .disconnected)
                }
            }
            return
        }
        do {
            let mode = try message.selectionMode()
            try SystemPermissions().requireBoth()
            self.mode = mode
            visualCursor = message.visualCursor
            monitor = try ReleaseMonitor { [weak self] in self?.shutdown(.disconnected) }
            hotKey = try EmergencyStop { [weak self] in self?.shutdown(.stop) }
            if let target = message.target {
                operation = Task {
                    do {
                        let (filter, instance) = try await ApplicationResolver.bind(target)
                        try Task.checkCancellation()
                        selected(.success(filter), binding: target, instance: instance)
                    } catch {
                        failSelection(error as? Failure ?? .disconnected)
                    }
                }
            } else {
                picker = Picker { [weak self] result in self?.selected(result) }
                focus.beginSelection()
                picker?.start()
            }
        } catch {
            failSelection(error as? Failure ?? .disconnected)
        }
    }

    private func selected(_ result: Result<SCContentFilter, Failure>, binding: ApplicationTarget? = nil,
                          instance: ApplicationInstance? = nil) {
        guard !stopped else { return }
        guard filter == nil, let request, let mode else { shutdown(.lost); return }
        do {
            let selection = try result.get()
            try SystemPermissions().requireBoth()
            guard selection.style == .window, selection.includedWindows.count == 1,
                  let item = selection.includedWindows.first, item.windowLayer == 0, item.windowID != 0,
                  let owner = item.owningApplication, owner.processID > 0,
                  ApplicationCandidate.isExternal(owner.bundleIdentifier),
                  let app = NSRunningApplication(processIdentifier: owner.processID)
            else { throw Failure.lost }
            let title: String
            if let binding {
                guard let instance else { throw Failure.lost }
                try instance.verify(binding, pid: owner.processID, window: item.windowID, bundle: owner.bundleIdentifier)
                title = try instance.app.displayName()
            } else {
                title = Self.title(application: owner.applicationName, window: item.title)
            }
            let target = LiveWindow(identity: WindowIdentity(id: item.windowID, pid: owner.processID),
                                    application: app, mode: mode, cursor: { [weak self] in self?.cursor },
                                    focus: focus, generation: instance?.generation)
            guard target.exists() else { throw Failure.lost }
            if picker != nil { focus.selected(target.identity) }
            window = target
            filter = selection
            finish(Response(id: request, identity: identity, title: title, mode: mode, target: binding))
            observe()
        } catch {
            failSelection(error as? Failure ?? .disconnected)
        }
    }

    static func title(application: String, window: String?) -> String {
        let app = localLabel(application, limit: 96)
        let name = localLabel(window ?? "", limit: 256)
        if name.isEmpty { return app }
        return localLabel(app.isEmpty || name.hasPrefix(app) ? name : app + " · " + name, limit: 256)
    }

    private func observationGeometry(_ window: LiveWindow, _ message: Request) async throws -> Geometry {
        if window.mode == .background {
            guard message.waitForForegroundMs == 0, message.expected == observed else { throw Failure.moved }
            return try window.check(message.expected)
        }
        guard let wait = message.waitForForegroundMs, (0...15_000).contains(wait),
              (wait == 0 && message.expected != nil && message.expected == observed)
                || (wait > 0 && message.expected == nil) else { throw Failure.moved }
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(wait))
        while true {
            try Task.checkCancellation()
            do { return try window.check(message.expected) }
            catch let reason as Failure {
                guard (reason == .focus || reason == .occluded), ContinuousClock.now < deadline else { throw reason }
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private func observe() {
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification,
                     NSWorkspace.activeSpaceDidChangeNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification] {
            center.addObserver(self, selector: #selector(changed(_:)), name: name, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(changed(_:)),
                                               name: NSApplication.didChangeScreenParametersNotification, object: nil)
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkWindow() }
        }
    }

    @objc private func changed(_ notification: Notification) {
        if notification.name == NSWorkspace.activeSpaceDidChangeNotification ||
            notification.name == NSApplication.didChangeScreenParametersNotification {
            clearFeedback()
            checkWindow()
        } else if notification.name == NSWorkspace.didActivateApplicationNotification {
            guard mode == .background, observed != nil else { return }
            cursor?.hide()
            if (notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication) == window?.application {
                pause(.inUse)
            }
        } else if notification.name == NSWorkspace.didDeactivateApplicationNotification {
            let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            if mode == .foreground, app == window?.application && observed != nil { pause(.focus) }
        } else {
            shutdown(.disconnected)
        }
    }

    private func checkWindow() {
        guard let window else { return }
        do { try SystemPermissions().requireBoth() }
        catch { shutdown(error as? Failure ?? .disconnected); return }
        if !window.exists() { shutdown(.lost); return }
        guard let observed else { return }
        do { _ = try window.check(observed) }
        catch Failure.lost { shutdown(.lost) }
        catch Failure.screen { shutdown(.screen) }
        catch Failure.input { shutdown(.input) }
        catch Failure.moved { pause(.moved) }
        catch Failure.occluded { pause(.occluded) }
        catch Failure.inUse { pause(.inUse) }
        catch Failure.unavailable { pause(.unavailable) }
        catch Failure.disconnected { shutdown(.disconnected) }
        catch { pause(.focus) }
    }

    private func clearFeedback() {
        focus.resetClick()
        window?.backgroundFocus.reset()
        cursor?.hide()
        cursor = nil
    }

    private func pause(_ reason: Failure) {
        observed = nil
        canSend = false
        operation?.cancel()
        input?.releaseHeld()
        clearFeedback()
        write(Response(event: reason))
    }

    private func finish(_ reply: Response) {
        guard !stopped else { return }
        operation = nil
        input = nil
        request = nil
        write(reply)
    }

    private func failSelection(_ reason: Failure) {
        finish(Response(id: request, code: reason, delivery: .notSent))
        shutdown()
    }

    private func write(_ reply: Response) {
        writer.async {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            guard var data = try? encoder.encode(reply) else { return }
            data.append(10)
            try? FileHandle.standardOutput.write(contentsOf: data)
        }
    }

    func shutdown(_ event: Failure? = nil) {
        guard !stopped else { return }
        stopped = true
        operation?.cancel()
        input?.releaseHeld()
        clearFeedback()
        timer?.invalidate()
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        NotificationCenter.default.removeObserver(self)
        hotKey = nil
        picker?.close()
        monitor?.close()
        if let event { write(Response(event: event)) }
        writer.async { exit(0) }
    }
}
