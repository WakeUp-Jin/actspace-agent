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

    var privacyPane: URL? {
        let pane = self == .accessibility ? "Accessibility" : "ScreenCapture"
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)")
    }
}

struct SystemPermissions {
    let accessibility, screenRecording: Bool

    init(check: (Permission) -> Bool = { $0.granted }) {
        accessibility = check(.accessibility)
        screenRecording = check(.screenRecording)
    }

    subscript(permission: Permission) -> Bool {
        permission == .accessibility ? accessibility : screenRecording
    }

    // One explicit navigation, never a CGRequest dialog as well as System Settings.
    @MainActor
    static func resolve(_ request: Permission?, read: () -> SystemPermissions = { SystemPermissions() },
                        present: (Permission, URL) async -> Void = { await PermissionGuide.present($0, pane: $1) }) async -> SystemPermissions {
        let state = read()
        guard let request, !state[request], let pane = request.privacyPane, !Task.isCancelled else { return state }
        await present(request, pane)
        return read()
    }

    func requireBoth() throws {
        guard screenRecording else { throw Failure.screen }
        guard accessibility else { throw Failure.input }
    }
}
