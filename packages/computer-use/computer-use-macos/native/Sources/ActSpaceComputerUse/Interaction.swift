import AppKit

/// Local interaction state belongs to this single bound window. No persisted
/// consent, model-supplied confirmation or reusable direct-control grant.
@MainActor
final class Interaction {
    let bar = ControlBar()
    let inputs = Intervention()
    private var guidePoint: CGPoint?
    private var guideClicked = false
    private(set) var paused = false
    private var attempt: Int?
    private var activity: String?
    private var pending: (ticket: String, action: Int, deadline: ContinuousClock.Instant)?
    func discardDirect() { pending = nil }
    private(set) var changed = false
    func beginObservation() { changed = false }
    func invalidate(_ window: LiveWindow) {
        changed = true
        attempt = nil
        discardDirect()
        window.backgroundFocus.reset()
    }
    var onStop: () -> Void = {}

    func start(_ window: LiveWindow) throws {
        inputs.onInput = { [weak self] point in
            guard let self, !self.paused else { return }
            if self.inputs.direct { self.onStop(); return }
            if let aim = self.guidePoint, let point, hypot(point.x - aim.x, point.y - aim.y) <= 22 {
                self.guideClicked = true
                return
            }
            self.invalidate(window)
        }
        try inputs.start(window)
        bar.onStop = { [weak self] in self?.onStop() }
    }

    func place(_ window: LiveWindow, _ geometry: Geometry, _ cursor: CursorOverlay?) {
        if let cursor { cursor.alignControls() }
        else {
            bar.place(above: geometry.panelFrame(mainHeight: CGDisplayBounds(CGMainDisplayID()).height),
                      relativeTo: window.identity.id)
        }
    }

    func pause(takenOver: Bool) {
        guard !paused else { return }
        paused = true
        discardDirect()
        attempt = nil
        bar.update(.paused(takenOver: takenOver))
    }

    func resume() {
        guard paused else { return }
        paused = false
        bar.update(.working("正在重新观察"))
    }

    func close() {
        inputs.close()
        bar.close()
    }

    func working(_ action: String, activity name: String? = nil) {
        guard !paused else { return }
        if let name {
            activity = ["search": "正在搜索", "search_music": "正在搜索歌曲", "navigate": "正在浏览",
                        "read": "正在查看内容", "playback": "正在操作播放器"][name]
        }
        let label = ["type": "正在输入", "key": "正在按键", "click": "正在点击", "move": "正在移动",
                     "scroll": "正在滚动", "drag": "正在拖动"][action] ?? "正在观察窗口"
        bar.update(.working(action == "capture" ? activity ?? label : label))
    }

    func didSend(_ action: Input, independently: Bool) {
        attempt = independently ? action.hashValue : nil
    }

    func present(_ action: Input, cursor: CursorOverlay?, window: LiveWindow, geometry: Geometry) async throws {
        guard let x = action.x, let y = action.y, ["guide", "preview"].contains(action.action),
              let cursor else { throw Failure.unavailable }
        let point = CGPoint(x: x, y: y)
        guard geometry.contains(point) else { throw Failure.bounds }
        _ = try window.check(geometry)
        try window.hitTest(point)
        attempt = nil
        let preview = action.action == "preview"
        bar.update(.working(preview ? "正在预演，不会点击" : "正在指引位置"))
        try await cursor.approach(point)
        cursor.indicate(point, dashed: preview)
        defer { guidePoint = nil; cursor.clearIndication() }
        if preview {
            try await Task.sleep(for: .seconds(2))
        } else {
            guideClicked = false
            guidePoint = point
            bar.update(.working("请点击紫色光标处"))
            let until = ContinuousClock.now.advanced(by: .seconds(55))
            while !guideClicked && ContinuousClock.now < until {
                if changed { throw Failure.stale }
                guard cursor.windowID != nil else { throw Failure.occluded }
                try await Task.sleep(for: .milliseconds(50))
            }
            guard guideClicked else { throw Failure.timeout }
            // Let the user's mouse-up and the app's first repaint arrive.
            try await Task.sleep(for: .milliseconds(250))
        }
    }

    // The target only shows status. The ticket stays on the private Host/helper
    // connection and authorizes nothing until the matching session decision arrives.
    func prepareDirect(_ action: Input, window: LiveWindow, geometry: Geometry,
                       cursor: CursorOverlay?) async throws -> (ticket: String, canGuide: Bool) {
        guard !changed else { throw Failure.stale }
        guard !paused, attempt == action.hashValue,
              ["click", "drag", "scroll", "type", "key"].contains(action.action) else { throw Failure.invalid }
        attempt = nil
        let point = try action.steps(mode: .foreground).first?.point
        _ = try window.check(geometry, keyboard: point == nil)
        if let point {
            guard geometry.contains(point) else { throw Failure.bounds }
            try await cursor?.approach(point)
        }
        try Task.checkCancellation()
        _ = try window.check(geometry, keyboard: point == nil)
        guard !changed else { throw Failure.stale }
        let ticket = UUID().uuidString
        pending = (ticket, action.hashValue, .now.advanced(by: .seconds(30)))
        bar.update(.awaitingApproval)
        return (ticket, action.action == "click" && cursor != nil)
    }

    func commitDirect(_ action: Input, ticket: String, choice: String, window: LiveWindow, geometry: Geometry,
                      cursor: CursorOverlay?, verifyFrame: (_ afterActivation: Bool) async throws -> Void) async throws -> LiveWindow? {
        let request = pending
        discardDirect()
        guard !paused, let request, request.ticket == ticket, request.action == action.hashValue else { throw Failure.invalid }
        guard ContinuousClock.now < request.deadline else { throw Failure.timeout }
        try Task.checkCancellation()
        let point = try action.steps(mode: .foreground).first?.point
        if choice == "guide", action.action == "click", cursor != nil, let point {
            try await verifyFrame(false)
            try Task.checkCancellation()
            try await present(Input(action: "guide", x: point.x, y: point.y), cursor: cursor, window: window, geometry: geometry)
            return nil
        }
        guard choice == "direct-once" else { throw Failure.invalid }
        inputs.armDirect()
        var committed = false
        defer { if !committed { inputs.disarmDirect() } }
        bar.update(.direct)
        // A stale request must not even switch the foreground application.
        _ = try window.checkForObservation(geometry)
        if action.action != "click" {
            _ = try window.check(geometry, keyboard: point == nil)
        }
        try await verifyFrame(false)
        try Task.checkCancellation()
        guard !paused, inputs.direct else { throw Failure.paused }
        guard ContinuousClock.now < request.deadline else { throw Failure.timeout }
        let activate = !window.isFront
        if activate {
            guard LiveWindow.systemInputAvailable(held: false) else { throw Failure.focus }
            try await window.activateOnce()
        }
        try Task.checkCancellation()
        cursor?.reorder()
        try cursor?.observe(caption: nil)
        cursor?.alignControls()
        if activate && action.action == "click" { try await verifyFrame(true) }
        try Task.checkCancellation()
        guard !paused, inputs.direct else { throw Failure.paused }
        guard ContinuousClock.now < request.deadline else { throw Failure.timeout }
        _ = try window.check(geometry, keyboard: point == nil)
        let direct = LiveWindow(identity: window.identity, application: window.application, mode: .foreground,
                                cursor: window.cursor, focus: window.focus, generation: window.generation, controls: bar)
        _ = try direct.check(geometry, keyboard: point == nil)
        if let point { try direct.hitTest(point) }
        committed = true
        return direct
    }
}
