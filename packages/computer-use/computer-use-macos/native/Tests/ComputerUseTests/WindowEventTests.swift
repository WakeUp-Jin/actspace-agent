import AppKit
import Carbon.HIToolbox
import Testing
@testable import ActSpaceComputerUse

// Construct events without posting them. Use an ID outside AppKit's local windows.
@MainActor
struct WindowEventTests {
    let id: CGWindowID = 0x70ffffff
    let rect = CGRect(x: -1200.5, y: -180.5, width: 880, height: 640)
    let point = CGPoint(x: -1024.25, y: 77.25)
    private var destination: WindowEvent {
        get throws { WindowEvent(id: id, geometry: try Geometry(rect)) }
    }

    private func check(_ event: CGEvent, type: CGEventType, count: Int64? = nil) throws {
        let native = try #require(NSEvent(cgEvent: event))
        #expect(native.windowNumber == Int(id))
        #expect(event.type == type)
        if type == .keyDown || type == .keyUp { return }
        #expect(event.location == CGPoint(x: point.x - rect.minX, y: point.y - rect.minY))
        #expect(event.flags.isEmpty)
        if type == .scrollWheel { return }
        #expect(event.getIntegerValueField(.mouseEventWindowUnderMousePointer) == Int64(id))
        #expect(event.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent) == Int64(id))
        #expect(event.getIntegerValueField(.mouseEventNumber) == 0)
        if let count { #expect(event.getIntegerValueField(.mouseEventClickState) == count) }
    }

    @Test func mouseAndReleaseRemainLocalWithNoHardwareEventNumber() throws {
        let window = try destination
        try check(window.event(for: .move(point)), type: .mouseMoved)
        for (right, count) in [(false, 1), (false, 2), (true, 1)] {
            let down = Step.press(point, right, count)
            try check(window.event(for: down), type: right ? .rightMouseDown : .leftMouseDown, count: Int64(count))
            let release = try #require(down.held)
            try check(window.up(release), type: right ? .rightMouseUp : .leftMouseUp, count: Int64(count))
        }
        let dragStart = try window.event(for: .press(point, false, 1), dragging: true)
        try check(dragStart, type: .leftMouseDown, count: 0)
        try check(window.event(for: .drag(point)), type: .leftMouseDragged)
        for p in [CGPoint(x: rect.minX - 0.1, y: 0), CGPoint(x: rect.maxX, y: 0),
                  CGPoint(x: point.x, y: rect.maxY), CGPoint(x: point.x, y: CGFloat.nan)] {
            #expect(throws: Failure.bounds) { try window.event(for: .move(p)) }
            #expect(throws: Failure.bounds) { try window.up(.mouse(p, false, 1)) }
        }
        let invalid = WindowEvent(id: 0, geometry: window.geometry)
        #expect(throws: Failure.unavailable) { try invalid.event(for: .move(point)) }
        #expect(!invalid.isOwned(by: 1))
        #expect(!window.isOwned(by: 0))
    }

    @Test func pixelWheelRetainsBothDeltasAndDestination() throws {
        let wheel = try destination.event(for: .scroll(point, 86, -129))
        try check(wheel, type: .scrollWheel)
        let native = try #require(NSEvent(cgEvent: wheel))
        #expect(native.hasPreciseScrollingDeltas)
        #expect(native.scrollingDeltaX == 86)
        #expect(native.scrollingDeltaY == -129)
    }

    @Test func shortcutsAndUnicodeCarryActualTextOnlyOnKeyDown() throws {
        let window = try destination
        let text = String(repeating: "中", count: 19) + "🌲，a！"
        var received = [UInt16]()
        let steps = try Input(action: "type", text: text).steps(mode: .background)
        #expect(steps.count == text.unicodeScalars.count)
        for step in steps {
            let key = try window.event(for: step)
            try check(key, type: .keyDown)
            var length = 0
            var chunk = [UInt16](repeating: 0, count: 21)
            key.keyboardGetUnicodeString(maxStringLength: 21, actualStringLength: &length, unicodeString: &chunk)
            #expect((1...2).contains(length))
            received.append(contentsOf: chunk.prefix(length))
            let up = try window.up(#require(step.held))
            try check(up, type: .keyUp)
            #expect(up.flags.isEmpty)
            #expect(NSEvent(cgEvent: up)?.characters?.contains("中") != true)
        }
        #expect(received == Array(text.utf16))
        let flags: CGEventFlags = [.maskCommand, .maskShift]
        let shortcut = try window.event(for: .key(CGKeyCode(kVK_ANSI_Z), flags, nil))
        try check(shortcut, type: .keyDown)
        #expect(shortcut.flags == flags)
        #expect(shortcut.getIntegerValueField(.keyboardEventKeycode) == Int64(kVK_ANSI_Z))
    }

    @Test func crashRecoveryPreservesOneRouteAndDrainsOnlyPendingEvents() throws {
        var window = try destination
        window.generation = ProcessGeneration(pid: 42, seconds: 123, microseconds: 999)
        let route = EventRoute.background(window)
        let release = Release.mouse(point, false, 1)
        let packet = try JSONEncoder().encode(UpEvent(pid: 42, release: release, route: route))
        let key = try JSONEncoder().encode(UpEvent(pid: 42, release: .key(0), route: route))
        let clear = try JSONEncoder().encode(UpEvent(pid: 42, release: nil, route: route))
        for record in [packet, key, clear] {
            #expect(record.count + 1 <= PIPE_BUF)
            let decoded = try JSONDecoder().decode(UpEvent.self, from: record)
            #expect(decoded.route == route)
            if decoded.release != nil {
                let event = try #require(decoded.make())
                try check(event, type: record == key ? .keyUp : .leftMouseUp)
            }
        }
        for records in [[packet], [packet, key], [packet, clear], [clear], [packet, Data([1])]] {
            var recovered: [UpEvent] = []
            var waits: [TimeInterval] = []
            ReleaseMonitor.recover(read: { take in
                for record in records where !take(record) { break }
            }, release: { recovered.append($0) }, now: { 1.0 }, drain: { waits.append($0) })
            #expect(waits == (records == [clear] ? [] : [0.15]))
            if records.last == clear { #expect(recovered.isEmpty) }
            else {
                #expect(recovered.count == 1)
                #expect(recovered[0].route == route)
                #expect(recovered[0].release == (records.last == key ? .key(0) : release))
            }
        }
        var time = 0.0
        ReleaseMonitor.recover(read: { take in
            _ = take(packet)
            _ = take(clear)
            time = 1
        }, release: { _ in Issue.record("Duplicate release") }, now: { time },
           drain: { _ in Issue.record("The last release has already drained") })
    }
}

extension WindowEventTests {
    @Test func backgroundLowercaseAndDigitsUseTheirPhysicalKeys() throws {
        let letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        let base = try Input(action: "type", text: letters.lowercased()).steps(mode: .background)
        let shifted = try Input(action: "type", text: letters).steps(mode: .background)
        #expect(base.map(\.held) == shifted.map(\.held))
        let digits = (0...9).map(String.init).joined()
        let numbers = try Input(action: "type", text: digits).steps(mode: .background)
        let keys = [kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4,
                    kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]
        #expect(numbers.map(\.held) == keys.map { .key(CGKeyCode($0)) })
    }

    @Test func backgroundTextCarriesMatchingVirtualKeysForCodeDrivenControls() throws {
        let window = try destination
        let steps = try Input(action: "type", text: "kK9 .中🌲").steps(mode: .background)
        let codes = [kVK_ANSI_K, kVK_ANSI_K, kVK_ANSI_9, kVK_Space, kVK_ANSI_Period, 0, 0]
        #expect(steps.count == codes.count)
        for (step, code) in zip(steps, codes) {
            let down = try window.event(for: step)
            let up = try window.up(#require(step.held))
            #expect(down.getIntegerValueField(.keyboardEventKeycode) == Int64(code))
            #expect(up.getIntegerValueField(.keyboardEventKeycode) == Int64(code))
            #expect(down.flags.isEmpty && up.flags.isEmpty)
        }
    }
}
