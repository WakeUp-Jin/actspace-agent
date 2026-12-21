import AppKit
import CoreGraphics

// One picker and one target per helper. A hit test proves only mouse routing.
// For a possible sharing control also require picker provenance and a fresh click.
@MainActor
final class WindowFocus {
    private let visible: () throws -> [Window]
    private let counters: () -> [UInt32]
    private let now: () -> ContinuousClock.Instant
    private var beforePicker: Set<CGWindowID>?
    private var indicator: CGWindowID?
    private var pending: [UInt32]?
    private var click: (time: ContinuousClock.Instant, counters: [UInt32], geometry: Geometry, point: CGPoint)?

    init(visible: @escaping () throws -> [Window] = Window.visible,
         counters: @escaping () -> [UInt32] = {
             // Count hardware activity, never key values or injected session events.
             [CGEventType.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown, .flagsChanged].map {
                 CGEventSource.counterForEventType(.hidSystemState, eventType: $0)
             }
         },
         now: @escaping () -> ContinuousClock.Instant = { .now }) {
        self.visible = visible
        self.counters = counters
        self.now = now
    }

    func beginSelection(ids: @MainActor () -> Set<CGWindowID>? = {
        NSWindow.windowNumbers(options: .allApplications).map { Set($0.map(\.uint32Value)) }
    }) {
        beforePicker = ids()
    }

    func selected(_ target: WindowIdentity, retry: (@escaping @MainActor () -> Void) -> Void = { check in
        Task {
            try await Task.sleep(for: .seconds(1))
            check()
        }
    }) {
        defer { beforePicker = nil }
        guard let beforePicker, beforePicker.contains(target.id) else { return }
        func candidate() -> Window? {
            guard let windows = try? visible(), let index = windows.firstIndex(where: { $0.id == target.id }),
                  index > 0, windows[index].pid == target.pid else { return nil }
            let control = windows[index - 1]
            return control.isTitleControl(of: windows[index]) ? control : nil
        }
        if let control = candidate() {
            if !beforePicker.contains(control.id) { indicator = control.id }
            return
        }
        // One bounded retry. The system can install the control just after the picker callback.
        let deadline = now().advanced(by: .seconds(2))
        retry {
            guard self.now() < deadline, let control = candidate(), !beforePicker.contains(control.id) else { return }
            self.indicator = control.id
        }
    }

    func resetClick() {
        click = nil
        pending = nil
    }

    // A system sharing badge may appear only after the picker. Do not infer it from
    // a similar-looking window that was already present at selection time.
    func isSharingBadge(_ candidate: Window, of target: Window) -> Bool {
        candidate.id == indicator && candidate.isTitleControl(of: target)
    }

    func willSend(_ action: Input) {
        guard action.action != "type", action.action != "key" else { return }
        resetClick()
        if indicator != nil, action.action == "click", (action.button ?? "left") == "left", (action.count ?? 1) == 1 {
            pending = counters()
        }
    }

    func didSend(_ action: Input, in geometry: Geometry) {
        defer { pending = nil }
        guard let pending, pending == counters(), let x = action.x, let y = action.y,
              geometry.contains(CGPoint(x: x, y: y)), y >= geometry.y + 32 else { return }
        click = (now(), pending, geometry, CGPoint(x: x, y: y))
    }

    func control(for target: WindowIdentity, windows: [Window], expected: Geometry?,
                 hit: (CGPoint, CGWindowID) -> CGWindowID?) -> CGWindowID? {
        guard let indicator, pending != nil || click != nil else { return nil }
        let siblings = windows.filter { $0.pid == target.pid && $0.id != target.id }
        guard siblings.count == 1, siblings.first?.id == indicator else {
            resetClick()
            return nil
        }
        guard let click else { return nil }
        guard click.geometry == expected, now() < click.time.advanced(by: .seconds(180)),
              click.counters == counters(), hit(click.point, 0) == target.id else {
            resetClick()
            return nil
        }
        return indicator
    }
}
