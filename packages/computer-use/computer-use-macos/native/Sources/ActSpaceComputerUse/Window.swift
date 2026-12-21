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
               keyboard: Bool, cursor: CGWindowID? = nil, keyboardControl: CGWindowID? = nil,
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
        try SystemPermissions().requireBoth()
        guard sameProcess else { throw Failure.lost }
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
              session["CGSSessionScreenIsLocked"] as? Bool != true,
              session[kCGSessionOnConsoleKey as String] as? Bool == true else { throw Failure.disconnected }
        let windows: [Window]
        do { windows = try Window.visible() }
        catch { throw mode == .background ? Failure.unavailable : Failure.focus }
        if !windows.contains(where: { $0.id == identity.id }), !exists() { throw Failure.lost }
        let front = NSWorkspace.shared.frontmostApplication
        if mode == .background {
            cursor()?.review(windows)
            let geometry = try identity.checkBackground(
                front: front?.processIdentifier, active: application.isActive, windows: windows,
                expected: expected, isBadge: { focus?.isSharingBadge($0, of: $1) == true })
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
        guard application == front, application.isActive else { throw Failure.focus }
        return try identity.check(front: front?.processIdentifier, windows: windows, screens: screens,
                                  expected: expected, keyboard: keyboard, cursor: cursor()?.windowID,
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

    func hitTest(_ point: CGPoint) throws {
        // DispatchInput validates bounds and rechecks the destination for each
        // event. A global hit test would identify the user's covering window.
        if mode == .foreground { try identity.hitTest(point, hit: hit) }
        else { try backgroundFocus.checkPoint(point) }
    }

    func verifyForInput(_ geometry: Geometry, keyboard: Bool, held: Bool) throws {
        if mode == .foreground {
            let keys: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn]
            guard CGEventSource.flagsState(.hidSystemState).intersection(keys).isEmpty else { throw Failure.focus }
            if !held && [CGMouseButton.left, .right, .center].contains(where: {
                CGEventSource.buttonState(.hidSystemState, button: $0)
            }) { throw Failure.focus }
        }
        _ = try check(geometry, keyboard: keyboard)
    }
}
