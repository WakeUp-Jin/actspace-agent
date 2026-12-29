import CoreGraphics
import Foundation

enum ControlMode: String, Codable {
    case background, foreground
}

enum Failure: String, Error, Codable {
    case cancelled, busy, disconnected, timeout, paused, occluded, unsupported
    case changed = "application_changed"
    case missing = "application_not_found"
    case noWindow = "window_unavailable"
    case focus = "focus_lost"
    case unavailable = "background_unavailable"
    case inUse = "target_in_use"
    case lost = "target_lost"
    case moved = "geometry_changed"
    case geometry = "invalid_geometry"
    case bounds = "out_of_bounds"
    case screen = "screen_denied"
    case input = "input_denied"
    case invalid = "invalid_action"
    case capture = "capture_failed"
    case limit = "image_limit"
    case send = "input_failed"
    case stale = "stale_frame"
    case focusRequired = "input_focus_required"
    case stop = "emergency_stop"
}

enum Delivery: String, Encodable {
    case unknown, sent
    case notSent = "not_sent"
}

struct Geometry: Codable, Equatable {
    let x, y, width, height: Double

    init(_ rect: CGRect) throws {
        x = rect.origin.x
        y = rect.origin.y
        width = rect.width
        height = rect.height
        guard [x, y, width, height].allSatisfy({ $0.isFinite && abs($0) <= 1_000_000 }),
              width >= 1, height >= 1, !rect.isEmpty else { throw Failure.geometry }
    }

    var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }

    func contains(_ point: CGPoint) -> Bool {
        point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
    }
}

struct Request: Decodable {
    let id: Int
    let op: String
    let ticket: String?
    let choice: String?
    let mode: ControlMode?
    let expected: Geometry?
    let waitForForegroundMs: Int?
    let action: Input?
    let visualCursor: Bool?
    let bringToFront: Bool?
    let sessionFeedback: Bool?
    let caption: String?
    let feedback: OverlayFeedback?
    let activity: String?
    let request: Permission?
    let application: String?
    let applicationId: String?
    let target: ApplicationTarget?

    func selectionMode() throws -> ControlMode {
        guard let mode, request == nil, application == nil, applicationId == nil,
              (sessionFeedback == nil || mode == .background),
              (op == "select" && target == nil && bringToFront == nil) ||
              (op == "bind" && target != nil && mode == .background)
        else { throw Failure.invalid }
        return mode
    }
}

struct Response: Encodable {
    var id: Int?
    var event: Failure?
    var interactive: Bool?
    var overlayFeedback: Bool?
    var sessionApproval: Bool?
    var ticket: String?
    var canGuide: Bool?
    var resume: Bool?
    var guided: Bool?
    var code: Failure?
    var delivery: Delivery?
    var identity: String?
    var title: String?
    var mode: ControlMode?
    var geometry: Geometry?
    var wholeWindow: Bool?
    var width: Int?
    var height: Int?
    var png: String?
    var visual: VisualChange?
    var occluded: Bool?
    var overlayHidden: Bool?
    var accessibility: Bool?
    var screenRecording: Bool?
    var application: ApplicationChoice?
    var target: ApplicationTarget?
}

// Both the controller and its release monitor consume small, newline-delimited records.
func readLines(_ process: (Data) -> Bool) {
    var line = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
        let count = read(STDIN_FILENO, &buffer, buffer.count)
        if count < 0 && errno == EINTR { continue }
        guard count > 0 else { return }
        for byte in buffer.prefix(count) {
            if byte == 10 {
                guard process(line) else { return }
                line.removeAll(keepingCapacity: true)
            } else if line.count < 16_384 {
                line.append(byte)
            } else {
                return
            }
        }
    }
}
