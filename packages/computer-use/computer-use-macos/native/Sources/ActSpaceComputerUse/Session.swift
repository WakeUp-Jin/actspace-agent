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
    private var fingerprint: VisualObservation.Fingerprint?
    private var afterClick = false
    private var lastID = 0
    private var request: Int?
    private var operation: Task<Void, Never>?
    private var input: DispatchInput?
    private var visualCursor: Bool?
    private var sessionFeedback = false
    private var cursor: CursorOverlay?
    private var interaction: Interaction?
    private var stopped = false
    private var suspended = false
    private var timer: Timer?
    private let writer = DispatchQueue(label: "actspace.computer-use.response")

    func receive(_ message: Request) {
        guard !stopped else { return }
        if message.op == "resume", message.id == 0 {
            suspended = false
            interaction?.resume()
            return
        }
        if message.id == 0, message.op == "hideCursor" || message.op == "hold" {
            suspended = message.op == "hideCursor" && interaction != nil
            if message.op == "hold" { interaction?.pause(takenOver: false) }
            else { interaction?.bar.orderOut(nil) }
            observed = nil
            canSend = false
            clearFeedback()
            if !suspended { checkWindow() }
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
        if message.op != "direct" { interaction?.discardDirect() }
        let previous = canSend
        canSend = false
        operation = Task {
            do {
                try Task.checkCancellation()
                guard !suspended, interaction?.paused != true else { throw Failure.paused }
                if interaction?.changed == true && (message.op != "capture" || message.caption != nil) {
                    throw Failure.stale
                }
                if message.op != "feedback" { cursor?.clearPresentation() }
                switch message.op {
                case "feedback":
                    guard previous, let expected = message.expected, observed == expected else { throw Failure.stale }
                    guard let feedback = message.feedback, let cursor, interaction != nil else { throw Failure.invalid }
                    do {
                        _ = try window.check(expected)
                        try await cursor.display(feedback)
                        // An automatic grant ends with the run. Leave the last answer readable
                        // without extending access beyond grant release, pause or stop.
                        if feedback.action == "answer" {
                            for _ in 0..<30 {
                                if cursor.answer == nil && !cursor.hasAnnotations { break }
                                try await Task.sleep(for: .milliseconds(100))
                            }
                        }
                        try Task.checkCancellation()
                        guard observed == expected, interaction?.changed != true else { throw Failure.stale }
                        _ = try window.check(expected)
                        canSend = true
                        finish(Response(id: message.id, delivery: .notSent))
                    } catch let failure as Failure where [.invalid, .occluded, .bounds].contains(failure) {
                        // A missing presentation surface never consumes the live input frame.
                        canSend = !suspended && observed == expected && interaction?.changed != true
                        finish(Response(id: message.id, code: failure, delivery: .notSent))
                    }
                case "capture":
                    interaction?.beginObservation()
                    if let caption = message.caption {
                        guard message.expected != nil, previous, !caption.isEmpty,
                              localLabel(caption, limit: 80) == caption else { throw Failure.invalid }
                    }
                    if message.expected == nil {
                        clearFeedback()
                        observed = nil
                    }
                    let geometry = try await observationGeometry(window, message)
                    interaction?.working("capture", activity: message.activity)
                    if cursor == nil {
                        cursor = CursorOverlay(geometry: geometry, enabled: visualCursor,
                                               backgroundWindow: window.mode == .background ? window.identity : nil,
                                               focus: focus)
                        cursor?.controls = interaction?.bar
                    }
                    // A send consumes canSend. An explicit observation has no settling delay.
                    let image = try await window.observeFrame(filter: filter, geometry: geometry,
                        after: previous ? nil : fingerprint, click: afterClick, caption: message.caption)
                    try Task.checkCancellation()
                    if interaction?.changed == true { throw Failure.stale }
                    if !image.occluded && !image.overlayHidden { interaction?.place(window, geometry, cursor) }
                    observed = geometry
                    afterClick = false
                    fingerprint = image.occluded ? nil : image.fingerprint
                    canSend = !image.occluded
                    finish(Response(id: message.id, identity: identity, geometry: geometry, wholeWindow: true,
                                    width: image.size.width, height: image.size.height,
                                    png: image.png.base64EncodedString(), visual: image.visual,
                                    occluded: image.occluded ? true : nil, overlayHidden: image.overlayHidden ? true : nil))
                case "prepareDirect":
                    guard previous, let expected = message.expected, observed == expected, let interaction,
                          let action = message.action, fingerprint != nil else { throw Failure.stale }
                    let pending = try await interaction.prepareDirect(action, window: window, geometry: expected, cursor: cursor)
                    finish(Response(id: message.id, ticket: pending.ticket, canGuide: pending.canGuide, delivery: .notSent))
                case "send", "direct", "present":
                    guard previous || message.op == "direct", let expected = message.expected, observed == expected else { throw Failure.stale }
                    guard let action = message.action else { throw Failure.invalid }
                    defer { interaction?.inputs.disarmDirect() }
                    if message.op == "present" {
                        guard let interaction else { throw Failure.invalid }
                        try await interaction.present(action, cursor: cursor, window: window, geometry: expected)
                        finish(Response(id: message.id, delivery: .notSent))
                        return
                    }
                    var route = window
                    if message.op == "direct" {
                        guard let interaction, let ticket = message.ticket, let choice = message.choice else { throw Failure.invalid }
                        guard let baseline = fingerprint else { throw Failure.stale }
                        let direct = try await interaction.commitDirect(action, ticket: ticket, choice: choice,
                            window: window, geometry: expected, cursor: cursor) { afterActivation in
                            let current = try await Capture.sampleFrame(filter: filter, geometry: expected) {
                                _ = try window.checkForObservation(expected)
                            }
                            guard baseline.matchesApproval(current.fingerprint, action: action, geometry: expected,
                                                           afterActivation: afterActivation)
                            else { throw Failure.stale }
                        }
                        guard let direct else {
                            finish(Response(id: message.id, guided: true, delivery: .notSent))
                            return
                        }
                        window.backgroundFocus.willSend(action)
                        route = direct
                    } else { interaction?.working(action.action) }
                    try await send(action, to: route, geometry: expected, monitor: monitor)
                    if message.op == "direct" { window.backgroundFocus.didSend(action, in: expected) }
                    interaction?.didSend(action, independently: message.op == "send")
                    finish(Response(id: message.id, delivery: .sent))
                default:
                    throw Failure.invalid
                }
            } catch {
                // Missing click evidence is recoverable only before the first key.
                // Keep the same window, but require a new observation and click.
                if !Task.isCancelled, error as? Failure == .focusRequired, input?.delivery == .notSent {
                    fingerprint = nil
                    finish(Response(id: message.id, code: .focusRequired, delivery: .notSent))
                    return
                }
                clearFeedback()
                if !Task.isCancelled {
                    interaction?.bar.detach()
                    interaction?.working("capture")
                }
                if input?.releaseFailed == true {
                    finish(Response(id: message.id, code: .disconnected, delivery: .unknown))
                    shutdown()
                    return
                }
                let failure = error as? Failure ?? .disconnected
                // Expiry during a partial text dispatch still pauses and must not be replayed.
                let code = Task.isCancelled ? Failure.paused : (failure == .focusRequired ? .unavailable : failure)
                finish(Response(id: message.id, code: code, delivery: input?.delivery ?? .notSent))
            }
        }
    }

    private func send(_ action: Input, to window: LiveWindow, geometry expected: Geometry, monitor: ReleaseMonitor) async throws {
        let events = Events(window: window, geometry: expected, monitor: monitor)
        let dispatch = DispatchInput(release: events.release)
        input = dispatch
        if window.mode == .background { window.backgroundFocus.willSend(action) }
        else { focus.willSend(action) }
        try await dispatch.run(action, expected: expected, mode: window.mode, verify: { keyboard in
            if window.mode == .background {
                if interaction?.changed == true { throw Failure.stale }
                try interaction?.inputs.verifyIdle()
            }
            try window.verifyForInput(expected, keyboard: keyboard, held: dispatch.held != nil)
        }, hitTest: window.hitTest, post: { step in
            try events.post(step, dragging: action.action == "drag")
        }, approach: { point in
            try await window.approachForInput(point)
        }, didPost: { step, held in
            cursor?.posted(step, held: held)
        })
        afterClick = action.action == "click"
        if action.action == "type" || action.action == "key" {
            cursor?.keyboardFeedback(action.action == "type")
        }
        if window.mode == .background { window.backgroundFocus.didSend(action, in: expected) }
        else { focus.didSend(action, in: expected) }
    }

    private func finishPermissions(_ id: Int, _ state: SystemPermissions) {
        finish(Response(id: id, accessibility: state.accessibility, screenRecording: state.screenRecording))
        shutdown()
    }

    private func start(_ message: Request) {
        // Probes are single-use and independent of the hot key, release monitor and lease.
        if message.op == "permissions" {
            let state = SystemPermissions(request: message.request)
            if let permission = message.request, !permission.granted, let url = PermissionOwner.current() {
                operation = Task {
                    let guide = PermissionGuide(url: url, permission: permission)
                    try? await guide.run(permission)
                    self.finishPermissions(message.id, SystemPermissions())
                }
            } else {
                finishPermissions(message.id, state)
            }
            return
        }
        if ["resolve", "open"].contains(message.op), let application = message.application {
            operation = Task {
                do {
                    let choice: ApplicationChoice
                    if message.op == "open" {
                        guard let expected = message.applicationId else { throw Failure.invalid }
                        choice = try await ApplicationResolver.open(application, expected: expected, bringToFront: message.bringToFront == true)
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
            sessionFeedback = mode == .background && message.sessionFeedback == true
            monitor = try ReleaseMonitor { [weak self] in self?.shutdown(.disconnected) }
            hotKey = try EmergencyStop { [weak self] in self?.shutdown(.stop) }
            if let target = message.target {
                operation = Task {
                    do {
                        let (filter, instance) = try await ApplicationResolver.bind(target)
                        try Task.checkCancellation()
                        if message.bringToFront == true {
                            guard let item = filter.includedWindows.first, let owner = item.owningApplication,
                                  let app = NSRunningApplication(processIdentifier: owner.processID) else { throw Failure.lost }
                            try instance.verify(target, pid: owner.processID, window: item.windowID, bundle: owner.bundleIdentifier)
                            let live = LiveWindow(identity: WindowIdentity(id: item.windowID, pid: owner.processID),
                                                  application: app, mode: mode, generation: instance.generation)
                            try await live.bringToFront()
                        }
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
                                    focus: focus, generation: instance?.generation, sessionFeedback: sessionFeedback)
            guard target.exists() else { throw Failure.lost }
            if picker != nil { focus.selected(target.identity) }
            if mode == .background {
                let controls = Interaction()
                controls.inputs.delivering = { [weak self] in self?.input?.delivery == .unknown }
                controls.inputs.onConflict = { [weak self] in self?.pause(.inUse) }
                controls.onStop = { [weak self] in self?.shutdown(.stop) }
                controls.bar.onPause = { [weak self] in self?.pause(.paused) }
                controls.bar.onResume = { [weak self] in self?.write(Response(resume: true)) }
                try controls.start(target)
                interaction = controls
            }
            window = target
            filter = selection
            finish(Response(id: request, interactive: interaction == nil ? nil : true,
                            overlayFeedback: interaction != nil && visualCursor != false ? true : nil,
                            sessionApproval: interaction == nil ? nil : true, identity: identity, title: title, mode: mode, target: binding))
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
            return try window.checkForObservation(message.expected)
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
            if observed != nil || operation != nil { pause(.moved) }
            checkWindow()
        } else if notification.name == NSWorkspace.didActivateApplicationNotification {
            guard mode == .background, !suspended, let window else { return }
            if (notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication) == window.application {
                cursor?.reorder()
                if let observed, let geometry = try? window.check(observed) { interaction?.place(window, geometry, cursor) }
            }
            checkWindow()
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
        if let interaction, interaction.paused {
            if let geometry = try? window.check(nil) { interaction.place(window, geometry, nil) }
            return
        }
        guard let observed else { return }
        do { _ = try window.check(observed) }
        catch Failure.lost { shutdown(.lost) }
        catch Failure.screen { shutdown(.screen) }
        catch Failure.input { shutdown(.input) }
        catch Failure.moved where mode == .background && interaction?.inputs.direct != true {
            if input?.delivery == .unknown { pause(.inUse); return }
            // Keep the bound window. Its previous coordinates and click no longer apply.
            interaction?.invalidate(window)
            interaction?.bar.detach()
            canSend = false
            self.observed = nil
            clearFeedback()
        }
        catch Failure.moved { pause(.moved) }
        catch Failure.occluded where mode == .background {
            if !window.sessionFeedback { window.backgroundFocus.reset() }
            interaction?.bar.detach()
            // Restore the relative panel even when the Agent is between requests.
            // Never activate the target from an observation or a timer.
            if operation == nil, !suspended, let cursor {
                try? cursor.observe(caption: nil)
            }
        }
        catch Failure.occluded { pause(.occluded) }
        catch Failure.inUse { pause(.inUse) }
        catch Failure.unavailable { pause(.unavailable) }
        catch Failure.disconnected { shutdown(.disconnected) }
        catch { pause(.focus) }
    }

    private func clearFeedback() {
        interaction?.discardDirect()
        afterClick = false
        fingerprint = nil
        focus.resetClick()
        window?.backgroundFocus.reset()
        cursor?.hide()
        cursor = nil
    }

    private func pause(_ reason: Failure) {
        guard !stopped, !suspended, interaction?.paused != true else { return }
        if reason == .paused || reason == .inUse {
            interaction?.pause(takenOver: reason == .inUse)
        } else {
            suspended = interaction != nil
            interaction?.bar.orderOut(nil)
        }
        observed = nil
        canSend = false
        operation?.cancel()
        input?.releaseHeld()
        clearFeedback()
        if interaction?.paused == true { checkWindow() }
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
        // Input stops now. Keep the cross-process lease until the last panel
        // is gone, even if another Host is ready to bind a different window.
        let ending = event == nil && operation == nil ? cursor : nil
        if ending != nil { cursor = nil }
        clearFeedback()
        interaction?.close()
        timer?.invalidate()
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        NotificationCenter.default.removeObserver(self)
        hotKey = nil
        picker?.close()
        let terminate = { [self] in
            monitor?.close()
            if let event { write(Response(event: event)) }
            writer.async { exit(0) }
        }
        if let ending { ending.finish(terminate) } else { terminate() }
    }
}
