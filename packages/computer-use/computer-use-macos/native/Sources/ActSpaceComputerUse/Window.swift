import AppKit
import CoreGraphics

struct Window {
    let id: CGWindowID
    let pid: pid_t
    let layer: Int
    let rect: CGRect
    let alpha: Double

    init(id: CGWindowID, pid: pid_t, layer: Int, rect: CGRect, alpha: Double) {
        self.id = id
        self.pid = pid
        self.layer = layer
        self.rect = rect
        self.alpha = alpha
    }

    init(_ info: [String: Any]) throws {
        guard let id = info[kCGWindowNumber as String] as? CGWindowID,
              let pid = info[kCGWindowOwnerPID as String] as? pid_t,
              let layer = info[kCGWindowLayer as String] as? Int,
              let alpha = info[kCGWindowAlpha as String] as? Double,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds) else { throw Failure.focus }
        self.init(id: id, pid: pid, layer: layer, rect: rect, alpha: alpha)
    }

    static func visible() throws -> [Window] {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                    kCGNullWindowID) as? [[String: Any]]
        else { throw Failure.focus }
        return try rows.map(Window.init)
    }

    // Known system sharing control in logical points. This identifies a candidate only.
    func isTitleControl(of target: Window) -> Bool {
        let bounds = CGRect(x: target.rect.minX + 6, y: target.rect.minY + 6, width: 66, height: 20)
        return pid == target.pid && layer == 0 && alpha == 1 && rect == bounds
            && target.rect.contains(bounds.insetBy(dx: -4, dy: -4))
    }

    static func firstHit(below: CGWindowID, cursor: CGWindowID?, owner: (CGWindowID) -> pid_t?,
                         query: (CGWindowID) -> CGWindowID?) -> CGWindowID? {
        guard let top = query(below), top != 0 else { return nil }
        guard top == cursor else { return top }
        guard owner(top) == getpid() else { return nil }
        return query(top)
    }
}

struct WindowIdentity {
    let id: CGWindowID
    let pid: pid_t

    func hitTest(_ point: CGPoint, hit: (CGPoint, CGWindowID) -> CGWindowID?) throws {
        guard hit(point, 0) == id else { throw Failure.occluded }
    }

    // Linear in current visible windows. Fixed probe count per intersection. Pointer
    // delivery separately checks every actual point, including every drag step.
    func check(front: pid_t?, windows: [Window], screens: [CGRect], expected: Geometry?,
               keyboard: Bool, singleAction: Bool = false,
               cursor: CGWindowID? = nil, keyboardControl: CGWindowID? = nil,
               hit: (CGPoint, CGWindowID) -> CGWindowID? = { _, _ in nil }) throws -> Geometry {
        guard let index = windows.firstIndex(where: { $0.id == id }) else { throw Failure.focus }
        let target = windows[index]
        guard target.pid == pid else { throw Failure.lost }
        guard target.layer == 0, target.alpha > 0, front == pid else { throw Failure.focus }
        let geometry = try Geometry(target.rect)
        guard expected == nil || expected == geometry else { throw Failure.moved }
        guard screens.contains(where: { $0.contains(target.rect) }) else { throw Failure.occluded }

        for (offset, other) in windows.enumerated() where offset != index {
            if other.id == cursor && other.pid == getpid() { continue }
            // Alpha and mouse transparency do not establish keyboard eligibility.
            guard (other.pid == pid && keyboard) || (!other.rect.isEmpty && other.alpha > 0) else { continue }
            if other.pid == pid {
                if offset > index && !keyboard { continue }
                let box = other.rect
                let center = CGPoint(x: box.midX, y: box.midY)
                guard offset == index - 1, other.isTitleControl(of: target),
                      !keyboard || keyboardControl == other.id,
                      hit(center, 0) == other.id, hit(center, other.id) == id,
                      hit(CGPoint(x: box.maxX + 3, y: box.midY), 0) == id,
                      hit(CGPoint(x: box.midX, y: box.maxY + 3), 0) == id,
                      hit(CGPoint(x: target.rect.midX, y: target.rect.midY), 0) == id
                else { throw Failure.focus }
                continue
            }
            guard offset < index else { continue }
            let overlap = other.rect.intersection(target.rect)
            // With explicit one-action consent a separate application's
            // non-overlapping window cannot receive this pointer gesture.
            // Keep active PID, sibling, overlap and per-point checks intact.
            if singleAction && !keyboard && overlap.isEmpty { continue }
            if other.layer == 0 { throw overlap.isEmpty ? Failure.focus : Failure.occluded }
            guard !overlap.isEmpty else { continue }
            // WindowServer bounds include transparent surfaces. Check the visible
            // intersection, inset from rounded corners, without skipping any layer.
            let inner = overlap.insetBy(dx: overlap.width / 5, dy: overlap.height / 5)
            for point in [CGPoint(x: inner.midX, y: inner.midY),
                          CGPoint(x: inner.minX, y: inner.minY), CGPoint(x: inner.maxX, y: inner.minY),
                          CGPoint(x: inner.minX, y: inner.maxY), CGPoint(x: inner.maxX, y: inner.maxY)] {
                try hitTest(point, hit: hit)
            }
        }
        return geometry
    }
}

@MainActor
struct LiveWindow {
    let identity: WindowIdentity
    let application: NSRunningApplication
    let mode: ControlMode
    let backgroundFocus = BackgroundFocus()
    var cursor: () -> CursorOverlay? = { nil }
    var focus: WindowFocus? = nil
    var generation: ProcessGeneration?
    var controls: ControlBar?
    var sessionFeedback = false

    // A one-shot presentation request. The input route remains window-scoped.
    // Check both the approved process generation and single-window isolation first.
    func bringToFront() async throws {
        guard mode == .background else { throw Failure.invalid }
        _ = try checkForObservation(nil)
        try Task.checkCancellation()
        try await activateOnce()
        _ = try checkForObservation(nil)
    }

    var isFront: Bool {
        application.isActive && NSWorkspace.shared.frontmostApplication == application
    }

    func activateOnce() async throws {
        if isFront { return }
        guard exists(), application.activate(options: []) else { throw Failure.focus }
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(900))
        while !isFront && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(40))
        }
        try Task.checkCancellation()
        guard exists() else { throw Failure.lost }
        guard isFront else { throw Failure.focus }
    }

    private func owner(_ id: CGWindowID) -> pid_t? {
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
        return rows?.first?[kCGWindowOwnerPID as String] as? pid_t
    }

    private var sameProcess: Bool {
        guard !application.isTerminated, application.processIdentifier == identity.pid else { return false }
        guard let generation else { return true }
        return (try? ProcessGeneration.current(identity.pid)) == generation
    }

    func exists() -> Bool {
        sameProcess && owner(identity.id) == identity.pid
    }

    func check(_ expected: Geometry?, keyboard: Bool = false) throws -> Geometry {
        try validate(expected, keyboard: keyboard, requireFeedback: true)
    }

    // Single-window capture still verifies the owner, generation, isolation,
    // permissions and geometry. Only background presentation can be deferred.
    func checkForObservation(_ expected: Geometry?) throws -> Geometry {
        try validate(expected, keyboard: false, requireFeedback: false)
    }

    private func validate(_ expected: Geometry?, keyboard: Bool, requireFeedback: Bool) throws -> Geometry {
        try SystemPermissions().requireBoth()
        guard sameProcess else { throw Failure.lost }
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
              session["CGSSessionScreenIsLocked"] as? Bool != true,
              session[kCGSessionOnConsoleKey as String] as? Bool == true else { throw Failure.disconnected }
        let windows: [Window]
        do { windows = try Window.visible() }
        catch { throw mode == .background ? Failure.unavailable : Failure.focus }
        if !windows.contains(where: { $0.id == identity.id }), !exists() { throw Failure.lost }
        if mode == .background {
            let geometry = try identity.checkBackground(
                windows: windows,
                expected: expected, isBadge: { focus?.isSharingBadge($0, of: $1) == true })
            if let overlay = cursor(), overlay.windowID == nil || !overlay.review(windows) {
                overlay.controls?.detach()
                if requireFeedback { throw Failure.occluded }
            }
            // The only same-process sibling that survived validation is the picker badge.
            backgroundFocus.excludeControl(windows.first(where: { $0.pid == identity.pid && $0.id != identity.id })?.rect)
            if keyboard { try backgroundFocus.requireClick(in: geometry) }
            return geometry
        }
        let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
        let screens = NSScreen.screens.map { screen in
            CGRect(x: screen.frame.minX, y: mainHeight - screen.frame.maxY,
                   width: screen.frame.width, height: screen.frame.height)
        }
        let front = NSWorkspace.shared.frontmostApplication
        guard application == front, application.isActive else { throw Failure.focus }
        // The direct route can be requested with cursor animation disabled.
        // Exclude only the helper's own bar from the window-order check.
        // Actual hit testing must still reject any point under its buttons.
        let controlID = controls?.visibleID ?? cursor()?.controlID
        let list = windows.filter { $0.pid != getpid() || $0.id != controlID }
        return try identity.check(front: front?.processIdentifier, windows: list, screens: screens,
                                  expected: expected, keyboard: keyboard, singleAction: controls != nil,
                                  cursor: cursor()?.windowID,
                                  keyboardControl: focus?.control(for: identity, windows: windows,
                                                                  expected: expected, hit: hit),
                                  hit: hit)
    }

    private func hit(_ point: CGPoint, below: CGWindowID) -> CGWindowID? {
        let appKitPoint = CGPoint(x: point.x, y: CGDisplayBounds(CGMainDisplayID()).height - point.y)
        return Window.firstHit(below: below, cursor: cursor()?.windowID, owner: owner) { number in
            CGWindowID(exactly: NSWindow.windowNumber(at: appKitPoint, belowWindowWithWindowNumber: Int(number)))
        }
    }

    func receivesPointer(at point: CGPoint) -> Bool { hit(point, below: 0) == identity.id }

    func hitTest(_ point: CGPoint) throws {
        // DispatchInput validates bounds and rechecks the destination for each
        // event. A global hit test would identify the user's covering window.
        if mode == .foreground { try identity.hitTest(point, hit: hit) }
        else { try backgroundFocus.checkPoint(point) }
    }

    static func systemInputAvailable(held: Bool,
                                     flags: CGEventFlags = CGEventSource.flagsState(.hidSystemState),
                                     pressed: (CGMouseButton) -> Bool = {
                                         CGEventSource.buttonState(.hidSystemState, button: $0)
                                     }) -> Bool {
        let keys: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn]
        guard flags.intersection(keys).isEmpty else { return false }
        return held || ![CGMouseButton.left, .right, .center].contains(where: pressed)
    }

    func verifyForInput(_ geometry: Geometry, keyboard: Bool, held: Bool) throws {
        if mode == .foreground && !Self.systemInputAvailable(held: held) { throw Failure.focus }
        let strict = mode != .background || !sessionFeedback
        _ = try validate(geometry, keyboard: keyboard, requireFeedback: strict)
    }

    func approachForInput(_ point: CGPoint) async throws {
        do { try await cursor()?.approach(point) }
        catch Failure.occluded where mode == .background && sessionFeedback {
            // The desktop still owns status and stop. Dispatch revalidates the
            // target and point after this animation, including on every drag step.
            cursor()?.controls?.detach()
        }
    }
}
