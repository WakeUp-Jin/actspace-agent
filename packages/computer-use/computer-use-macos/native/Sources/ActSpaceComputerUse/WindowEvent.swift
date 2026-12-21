import AppKit
import Carbon.HIToolbox

// Pass only this destination and the pending *release* to the recovery process.
// No keyboard text, screenshot or new permission travels over the monitor pipe.
struct WindowEvent: Equatable, Codable {
    let id: CGWindowID
    let geometry: Geometry
    var generation: ProcessGeneration?

    func isOwned(by pid: pid_t) -> Bool {
        if let generation, (try? ProcessGeneration.current(pid)) != generation { return false }
        guard pid > 0, id != 0,
              let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]],
              let row = rows.first, row[kCGWindowNumber as String] as? CGWindowID == id else { return false }
        return row[kCGWindowOwnerPID as String] as? pid_t == pid
    }

    func event(for step: Step, dragging: Bool = false) throws -> CGEvent {
        switch step {
        case .move(let point):
            return try pointer(.mouseMoved, at: point)
        case .press(let point, let right, let count):
            // A drag begins with a held button, not a request to activate a control.
            return try pointer(right ? .rightMouseDown : .leftMouseDown, at: point, count: dragging ? 0 : count)
        case .drag(let point):
            return try pointer(.leftMouseDragged, at: point, count: 1)
        case .scroll(let point, let dx, let dy):
            // The CG wheel constructor alone has no destination window. Copy just
            // the scroll fields into the addressed event, retaining its local point.
            let event = try pointer(.mouseMoved, at: point)
            guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                      wheel1: dy, wheel2: dx, wheel3: 0) else { throw Failure.unavailable }
            event.type = .scrollWheel
            for field: CGEventField in [
                .scrollWheelEventIsContinuous, .scrollWheelEventDeltaAxis1, .scrollWheelEventDeltaAxis2,
                .scrollWheelEventFixedPtDeltaAxis1, .scrollWheelEventFixedPtDeltaAxis2,
                .scrollWheelEventPointDeltaAxis1, .scrollWheelEventPointDeltaAxis2,
            ] {
                event.setIntegerValueField(field, value: wheel.getIntegerValueField(field))
            }
            return try checked(event)
        case .key(let code, let flags, let text):
            return try key(code, down: true, flags: flags, text: text)
        }
    }

    func up(_ release: Release) throws -> CGEvent {
        switch release {
        case .key(let code):
            return try key(code, down: false)
        case .mouse(let point, let right, let count):
            return try pointer(right ? .rightMouseUp : .leftMouseUp, at: point, count: count)
        }
    }

    private func checked(_ event: CGEvent?) throws -> CGEvent {
        guard id > 0, let event, NSEvent(cgEvent: event)?.windowNumber == Int(id) else {
            throw Failure.unavailable
        }
        return event
    }

    private func pointer(_ type: NSEvent.EventType, at point: CGPoint, count: Int = 0) throws -> CGEvent {
        guard geometry.contains(point) else { throw Failure.bounds }
        // AppKit cannot look up the frame of a foreign window in this process.
        // Encode a top-left local Quartz point through the AppKit coordinate flip.
        // Assigning CGEvent.location afterwards would erase the window-local point.
        let local = CGPoint(x: point.x - geometry.x, y: point.y - geometry.y)
        let appKit = CGPoint(x: local.x, y: CGDisplayBounds(CGMainDisplayID()).height - local.y)
        // There is no hardware event number. A nonzero number lets AppKit
        // reorder an inactive window on mouse-down even when focus stays put.
        let pressed = type == .leftMouseDown || type == .rightMouseDown || type == .leftMouseDragged
        let raw = NSEvent.mouseEvent(with: type, location: appKit, modifierFlags: [],
                                     timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id),
                                     context: nil, eventNumber: 0, clickCount: count, pressure: pressed ? 1 : 0)
        let event = try checked(raw?.cgEvent?.copy())
        guard event.getIntegerValueField(.mouseEventNumber) == 0,
              abs(event.location.x - local.x) <= 0.01, abs(event.location.y - local.y) <= 0.01 else {
            throw Failure.unavailable
        }
        event.flags = []
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(id))
        event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(id))
        return try checked(event)
    }

    private func key(_ code: CGKeyCode, down: Bool, flags: CGEventFlags = [], text: [UInt16]? = nil) throws -> CGEvent {
        let characters = text.map { String(decoding: $0, as: UTF16.self) } ?? Self.characters[code] ?? ""
        // keyUp never contains user text. A window-addressed key event also carries
        // the characters used by AppKit for menu commands and editor navigation.
        let raw = NSEvent.keyEvent(with: down ? .keyDown : .keyUp, location: .zero,
                                   modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(flags.rawValue)),
                                   timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id),
                                   context: nil, characters: characters, charactersIgnoringModifiers: characters,
                                   isARepeat: false, keyCode: code)
        let event = try checked(raw?.cgEvent?.copy())
        event.flags = flags
        // A virtual key without the explicit Unicode payload is resolved through
        // the user's input source (key code 0 alone produces "a" on a US layout).
        if let text {
            event.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
            var actual = [UInt16](repeating: 0, count: text.count)
            var length = 0
            event.keyboardGetUnicodeString(maxStringLength: actual.count, actualStringLength: &length,
                                           unicodeString: &actual)
            guard length == text.count, text == actual else { throw Failure.unavailable }
        }
        return try checked(event)
    }

    private static let characters: [CGKeyCode: String] = [
        CGKeyCode(kVK_Return): "\r", CGKeyCode(kVK_Tab): "\t", CGKeyCode(kVK_Escape): "\u{1B}",
        CGKeyCode(kVK_Delete): "\u{7F}", CGKeyCode(kVK_ForwardDelete): "\u{F728}", CGKeyCode(kVK_Space): " ",
        CGKeyCode(kVK_UpArrow): "\u{F700}", CGKeyCode(kVK_DownArrow): "\u{F701}",
        CGKeyCode(kVK_LeftArrow): "\u{F702}", CGKeyCode(kVK_RightArrow): "\u{F703}",
        CGKeyCode(kVK_Home): "\u{F729}", CGKeyCode(kVK_End): "\u{F72B}",
        CGKeyCode(kVK_PageUp): "\u{F72C}", CGKeyCode(kVK_PageDown): "\u{F72D}",
        CGKeyCode(kVK_ANSI_A): "a", CGKeyCode(kVK_ANSI_Z): "z",
    ]
}
