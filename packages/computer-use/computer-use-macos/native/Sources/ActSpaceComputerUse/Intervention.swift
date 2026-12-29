import AppKit

// No key values or characters are inspected or retained. Pointer motion alone
// matters only during the explicitly borrowed, single direct action.
@MainActor
final class Intervention {
    private var monitor: Any?
    private var local: Any?
    private var directSince: TimeInterval?
    var direct: Bool { directSince != nil }
    var onInput: (CGPoint?) -> Void = { _ in }

    // NSEvent.timestamp and systemUptime both count seconds since boot.
    // A delayed approval event may arrive after the decision. Never give
    // newly generated human input a time window in which it is ignored.
    func armDirect(since: TimeInterval = ProcessInfo.processInfo.systemUptime) { directSince = since }
    func disarmDirect() { directSince = nil }

    private func predatesDecision(_ timestamp: TimeInterval) -> Bool {
        guard let directSince else { return false }
        return timestamp > 0 && timestamp < directSince
    }

    enum Response { case ignore, refresh, pause, stop }
    var delivering: () -> Bool = { false }
    var onConflict: () -> Void = {}
    private var lastKey: TimeInterval?
    private var pointerDown = false

    // A competing input after dispatch starts can interleave with a gesture or
    // partial text. Before dispatch, a click or scroll only invalidates the image.
    static func response(_ type: NSEvent.EventType, own: Bool = false, direct: Bool,
                         keyDestination: Bool, pointerDestination: Bool, delivering: Bool) -> Response {
        guard !own else { return .ignore }
        if direct { return .stop }
        switch type {
        case .keyDown: guard keyDestination else { return .ignore }
        case .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
             .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            guard pointerDestination else { return .ignore }
        default: return .ignore
        }
        return delivering ? .pause : .refresh
    }

    func verifyIdle(now: TimeInterval = ProcessInfo.processInfo.systemUptime) throws {
        if pointerDown || lastKey.map({ now - $0 < 0.6 }) == true { throw Failure.inUse }
    }

    func start(_ window: LiveWindow) throws {
        let mask: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown, .flagsChanged,
                                          .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
                                          .leftMouseUp, .rightMouseUp, .otherMouseUp, .scrollWheel]
        // The global monitor excludes this process, including our control bar.
        local = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
            MainActor.assumeIsolated {
                if let self, self.direct, !self.predatesDecision(event.timestamp) { self.onInput(nil) }
            }
            return event
        }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] event in
            MainActor.assumeIsolated {
                guard let self, let cg = event.cgEvent else { return }
                if !self.direct && [.flagsChanged, .mouseMoved].contains(event.type) { return }
                let source = cg.getIntegerValueField(.eventSourceUnixProcessID)
                guard source != getpid() else { return }
                self.receive(event.type, at: cg.location, target: cg.getIntegerValueField(.eventTargetUnixProcessID),
                             window: window, timestamp: event.timestamp)
            }
        }
        guard monitor != nil, local != nil else { close(); throw Failure.unavailable }
    }

    func receive(_ type: NSEvent.EventType, at point: CGPoint, target: Int64, window: LiveWindow,
                 timestamp: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard !predatesDecision(timestamp) else { return }
        let key = type == .keyDown
        let keyboard = key && (target > 0 ? target == window.identity.pid : window.application.isActive)
        let drag = [.leftMouseDragged, .rightMouseDragged, .otherMouseDragged].contains(type)
        let down = [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type)
        let up = [.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type)
        let pointer = !direct && (drag ? pointerDown : (down || type == .scrollWheel) &&
            (target <= 0 || target == window.identity.pid) && window.receivesPointer(at: point))
        if up { pointerDown = false }
        if down { pointerDown = pointer }
        if keyboard { lastKey = timestamp }
        switch Self.response(type, direct: direct, keyDestination: keyboard, pointerDestination: pointer,
                             delivering: delivering()) {
        case .ignore: break
        case .pause: onConflict()
        case .refresh, .stop: onInput(type == .leftMouseDown ? point : nil)
        }
    }

    func close() {
        disarmDirect()
        if let monitor { NSEvent.removeMonitor(monitor) }
        if let local { NSEvent.removeMonitor(local) }
        monitor = nil
        local = nil
    }
}
