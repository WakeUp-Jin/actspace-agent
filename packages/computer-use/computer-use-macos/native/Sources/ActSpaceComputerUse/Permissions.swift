import AppKit
import CoreGraphics

enum Permission: String, Decodable {
    case accessibility, screenRecording

    var granted: Bool {
        switch self {
        case .accessibility: return CGPreflightPostEventAccess()
        case .screenRecording: return CGPreflightScreenCaptureAccess()
        }
    }

    func request() {
        switch self {
        case .accessibility: _ = CGRequestPostEventAccess()
        case .screenRecording: _ = CGRequestScreenCaptureAccess()
        }
    }

    var privacyPane: URL? {
        let pane = self == .accessibility ? "Accessibility" : "ScreenCapture"
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)")
    }
}

struct SystemPermissions {
    let accessibility, screenRecording: Bool

    // Check the capabilities used for event delivery and capture in this very process.
    // An explicit settings action may request only one capability. Always re-read the result.
    init(request: Permission? = nil, check: (Permission) -> Bool = { $0.granted },
         prompt: (Permission) -> Void = { $0.request() },
         open: (URL) -> Void = { _ = NSWorkspace.shared.open($0) }) {
        let missing = request.flatMap { check($0) ? nil : $0 }
        if let missing { prompt(missing) }
        accessibility = check(.accessibility)
        screenRecording = check(.screenRecording)
        // After an earlier denial the system may not prompt again. The desktop
        // also gives manual directions if this best-effort link is unavailable.
        if let missing, !(missing == .accessibility ? accessibility : screenRecording),
           let pane = missing.privacyPane { open(pane) }
    }

    func requireBoth() throws {
        guard screenRecording else { throw Failure.screen }
        guard accessibility else { throw Failure.input }
    }
}
