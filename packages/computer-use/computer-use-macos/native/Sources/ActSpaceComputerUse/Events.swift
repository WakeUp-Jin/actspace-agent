import CoreGraphics
import Foundation

// Choose once for the entire gesture. In particular, recovery cannot change a
// failed window-specific release into a global mouse-up.
enum EventRoute: Codable, Equatable {
    case foreground
    case background(WindowEvent)

    func post(_ event: CGEvent, pid: pid_t, keyboard: Bool) {
        switch self {
        case .foreground:
            if keyboard { event.postToPid(pid) }
            else { event.post(tap: .cghidEventTap) }
        case .background:
            event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(pid))
            event.postToPid(pid)
        }
    }
}

// The monitor sees only a pending up event, never typed text or a down event.
struct UpEvent: Codable {
    let pid: pid_t
    let release: Release?
    let route: EventRoute

    func make() -> CGEvent? {
        if case .background(let window) = route {
            guard let release else { return nil }
            return try? window.up(release)
        }
        switch release {
        case .key(let code):
            let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
            event?.flags = []
            return event
        case .mouse(let point, let right, let count):
            let event = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseUp : .leftMouseUp,
                                mouseCursorPosition: point, mouseButton: right ? .right : .left)
            event?.flags = []
            event?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
            return event
        case nil: return nil
        }
    }

    func post(_ event: CGEvent) throws {
        guard let release else { throw Failure.disconnected }
        if case .background(let window) = route, !window.isOwned(by: pid) { throw Failure.disconnected }
        if case .key = release { route.post(event, pid: pid, keyboard: true) }
        else { route.post(event, pid: pid, keyboard: false) }
    }
}

@MainActor
final class Events {
    private let monitor: ReleaseMonitor
    private let pid: pid_t
    private let route: EventRoute
    private var pending: (UpEvent, CGEvent)?

    init(window: LiveWindow, geometry: Geometry, monitor: ReleaseMonitor) {
        pid = window.identity.pid
        switch window.mode {
        case .foreground: route = .foreground
        case .background:
            route = .background(WindowEvent(id: window.identity.id, geometry: geometry, generation: window.generation))
        }
        self.monitor = monitor
    }

    func post(_ step: Step, dragging: Bool) throws {
        let event: CGEvent
        switch route {
        case .foreground: event = try foregroundEvent(step)
        case .background(let target): event = try target.event(for: step, dragging: dragging)
        }
        let up = UpEvent(pid: pid, release: step.held, route: route)
        if step.held != nil {
            guard let end = up.make() else {
                if case .background = route { throw Failure.unavailable }
                throw Failure.send
            }
            try monitor.notify(up)
            pending = (up, end)
        }
        route.post(event, pid: pid, keyboard: step.point == nil)
    }

    private func foregroundEvent(_ step: Step) throws -> CGEvent {
        let event: CGEvent?
        switch step {
        case .move(let point):
            event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point,
                            mouseButton: .left)
        case .press(let point, let right, let count):
            event = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseDown : .leftMouseDown,
                            mouseCursorPosition: point, mouseButton: right ? .right : .left)
            event?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
        case .drag(let point):
            event = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point,
                            mouseButton: .left)
        case .scroll(let point, let horizontal, let vertical):
            event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: vertical,
                            wheel2: horizontal, wheel3: 0)
            event?.location = point
        case .key(let code, _, let text):
            event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true)
            if let text { event?.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
        }
        guard let event else { throw Failure.send }
        event.flags = []
        if case .key(_, let flags, _) = step { event.flags = flags }
        return event
    }

    func release(_ release: Release) throws {
        guard let (up, event) = pending, up.release == release else { throw Failure.disconnected }
        // Leave the monitor armed when ownership could not be checked. Closing
        // the session gives it a final independent check on the original route.
        try up.post(event)
        pending = nil
        try monitor.notify(UpEvent(pid: pid, release: nil, route: route))
    }
}
