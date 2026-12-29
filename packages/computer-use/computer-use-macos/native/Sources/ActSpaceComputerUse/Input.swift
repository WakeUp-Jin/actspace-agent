import Carbon.HIToolbox
import CoreGraphics
import Foundation

struct Input: Decodable, Hashable {
    struct Point: Decodable, Hashable {
        let x, y: Double
        var location: CGPoint { CGPoint(x: x, y: y) }
    }

    let action: String
    var x, y: Double?
    var from, to: Point?
    var button: String?
    var count: Int?
    var deltaX, deltaY: Int?
    var key, text: String?

    private static let keys: [String: (Int, CGEventFlags)] = [
        "Enter": (kVK_Return, []), "Tab": (kVK_Tab, []), "Escape": (kVK_Escape, []),
        "Backspace": (kVK_Delete, []), "Delete": (kVK_ForwardDelete, []), "Space": (kVK_Space, []),
        "ArrowLeft": (kVK_LeftArrow, []), "ArrowRight": (kVK_RightArrow, []),
        "ArrowUp": (kVK_UpArrow, []), "ArrowDown": (kVK_DownArrow, []),
        "Home": (kVK_Home, []), "End": (kVK_End, []),
        "PageUp": (kVK_PageUp, []), "PageDown": (kVK_PageDown, []),
        "Shift+Tab": (kVK_Tab, .maskShift), "Command+A": (kVK_ANSI_A, .maskCommand),
        "Command+Z": (kVK_ANSI_Z, .maskCommand),
        "Command+Shift+Z": (kVK_ANSI_Z, [.maskCommand, .maskShift]),
    ]

    // Some custom controls inspect keyCode instead of the explicit Unicode
    // payload. Match printable ANSI keys on both down and up, without pressing
    // global modifiers or changing the user's input source.
    private static let textKeys: [Unicode.Scalar: CGKeyCode] = {
        let codes = [
            kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G,
            kVK_ANSI_H, kVK_ANSI_I, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N,
            kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R, kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U,
            kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z,
            kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4,
            kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9,
            kVK_Space, kVK_ANSI_Period, kVK_ANSI_Comma, kVK_ANSI_Minus, kVK_ANSI_Equal,
            kVK_ANSI_Slash, kVK_ANSI_Semicolon, kVK_ANSI_Quote, kVK_ANSI_LeftBracket,
            kVK_ANSI_RightBracket, kVK_ANSI_Backslash, kVK_ANSI_Grave,
        ]
        var keys: [Unicode.Scalar: CGKeyCode] = [:]
        let letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        let plain = letters.lowercased() + (0...9).map(String.init).joined() + #" .,-=/;'[]\`"#
        let shifted = letters + #")!@#$%^&*( ><_+?:"{}|~"#
        for row in [plain, shifted] {
            for (scalar, code) in zip(row.unicodeScalars, codes) { keys[scalar] = CGKeyCode(code) }
        }
        return keys
    }()

    func steps(mode: ControlMode = .foreground) throws -> [Step] {
        switch action {
        case "move", "click", "scroll":
            guard let x, let y else { throw Failure.invalid }
            let point = CGPoint(x: x, y: y)
            if action == "move" { return [.move(point)] }
            if action == "scroll" {
                guard let deltaX, let deltaY, (-2000...2000).contains(deltaX),
                      (-2000...2000).contains(deltaY), deltaX != 0 || deltaY != 0 else { throw Failure.invalid }
                return [.move(point), .scroll(point, Int32(-deltaX), Int32(-deltaY))]
            }
            let right = button == "right"
            let times = count ?? 1
            guard button == nil || button == "left" || right, times == 1 || (times == 2 && !right)
            else { throw Failure.invalid }
            let presses = (1...times).map { Step.press(point, right, $0) }
            // Custom controls often establish their hit target from a move
            // event before accepting a background click. The move is still
            // window-addressed and never moves the user's hardware pointer.
            return mode == .background ? [.move(point)] + presses : presses
        case "drag":
            guard let from = from?.location, let to = to?.location else { throw Failure.invalid }
            // Inactive views can lose a small drag handle between coalesced
            // events. Keep short moves precise and bound the full gesture.
            let distance = hypot(to.x - from.x, to.y - from.y)
            guard distance.isFinite else { throw Failure.bounds }
            let samples = mode == .background ? Int(min(150, max(30, ceil(distance / 2.5)))) : 30
            let path = (1...samples).map { index -> Step in
                let t = Double(index) / Double(samples)
                return .drag(CGPoint(x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y)))
            }
            return [.press(from, false, 1)] + path
        case "key":
            guard let key, let (code, flags) = Self.keys[key] else { throw Failure.invalid }
            return [.key(CGKeyCode(code), flags, nil)]
        case "type":
            guard let text, !text.isEmpty, text.utf16.count <= 2000,
                  !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
            else { throw Failure.invalid }
            // Some inactive editors ignore multi-character keyDown events.
            // One Unicode scalar per event keeps surrogate pairs together.
            if mode == .background {
                return text.unicodeScalars.map { .key(Self.textKeys[$0] ?? 0, [], Array($0.utf16)) }
            }
            // Do not change the pasteboard. Keep UTF-16 sequences intact at CoreGraphics' 20-unit limit.
            var result: [Step] = []
            var units: [UInt16] = []
            for scalar in text.unicodeScalars {
                if units.count + scalar.utf16.count > 20 {
                    result.append(.key(0, [], units))
                    units = []
                }
                units.append(contentsOf: scalar.utf16)
            }
            return result + [.key(0, [], units)]
        default:
            throw Failure.invalid
        }
    }
}

enum Step {
    case move(CGPoint)
    case press(CGPoint, Bool, Int)
    case drag(CGPoint)
    case scroll(CGPoint, Int32, Int32)
    case key(CGKeyCode, CGEventFlags, [UInt16]?)

    var point: CGPoint? {
        switch self {
        case .move(let point), .press(let point, _, _), .drag(let point), .scroll(let point, _, _): return point
        case .key: return nil
        }
    }

    var held: Release? {
        switch self {
        case .key(let key, _, _): return .key(key)
        case .press(let point, let right, let count): return .mouse(point, right, count)
        case .drag(let point): return .mouse(point, false, 1)
        default: return nil
        }
    }
}

enum Release: Codable, Equatable {
    case key(CGKeyCode)
    case mouse(CGPoint, Bool, Int)
}

// Every step runs on the main event loop, yielding between steps to service hotkey and stop events.
@MainActor
final class DispatchInput {
    private(set) var delivery = Delivery.notSent
    private(set) var held: Release?
    private(set) var releaseFailed = false
    private let release: (Release) throws -> Void

    init(release: @escaping (Release) throws -> Void) { self.release = release }

    func releaseHeld() {
        if let held {
            self.held = nil
            do { try release(held) }
            catch { releaseFailed = true }
        }
    }

    func run(_ input: Input, expected: Geometry, mode: ControlMode = .foreground, verify: (Bool) throws -> Void,
             hitTest: (CGPoint) throws -> Void, post: (Step) throws -> Void,
             approach: (CGPoint) async throws -> Void = { _ in },
             didPost: (Step, Bool) -> Void = { _, _ in }) async throws {
        guard !releaseFailed else { throw Failure.disconnected }
        let steps = try input.steps(mode: mode)
        let dragging = input.action == "drag"
        let dragDelay: UInt64 = mode == .background ? 12 : 16
        let keyDelay: UInt64 = mode == .background ? 1 : 8
        defer { releaseHeld() }

        try verify(steps.first?.point == nil)
        // Check the complete path before mouse-down, then recheck each actual step just before posting.
        for step in steps {
            if let point = step.point {
                guard expected.contains(point) else { throw Failure.bounds }
                try hitTest(point)
            }
        }
        // Only visual movement. No event or held button until the next verification.
        if let point = steps.first?.point { try await approach(point) }
        for (index, step) in steps.enumerated() {
            if index > 0 {
                let delay: UInt64 = dragging ? dragDelay : input.action == "click" ? 60 : keyDelay
                try await Task.sleep(nanoseconds: delay * 1_000_000)
            }
            try Task.checkCancellation()
            try verify(step.point == nil)
            if let point = step.point { try hitTest(point) }
            try post(step)
            held = step.held
            delivery = .unknown
            if !dragging || index == steps.count - 1 { releaseHeld() }
            guard !releaseFailed else { throw Failure.disconnected }
            if step.point != nil { didPost(step, held != nil) }
        }
        delivery = .sent
    }
}
