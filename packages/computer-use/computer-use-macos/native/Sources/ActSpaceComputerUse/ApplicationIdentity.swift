import CoreGraphics
import CryptoKit
import Darwin
import Foundation
import Security

private func digest(_ parts: String...) -> String {
    let bytes = Data(parts.joined(separator: "\0").utf8)
    return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
}

// Bind a durable grant to the running code's signed identifier, issuer and canonical executable.
// Do not accept a bundle ID, ad-hoc signature or an arbitrary self-signed certificate as proof.
struct ApplicationSignature {
    let identifier: String
    let signer: String
    let executable: URL

    static func verified(pid: pid_t) throws -> Self {
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid: pid] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest
        else { throw Failure.lost }

        func satisfies(_ expression: String) -> Bool {
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(expression as CFString, [], &requirement) == errSecSuccess,
                  let requirement else { return false }
            return SecCodeCheckValidity(guest, [], requirement) == errSecSuccess
        }

        var code: SecStaticCode?
        var information: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard satisfies("anchor apple generic"),
              SecCodeCopyStaticCode(guest, [], &code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code, flags, &information) == errSecSuccess,
              let info = information as? [String: Any],
              let identifier = info[kSecCodeInfoIdentifier as String] as? String, !identifier.isEmpty,
              let executable = info[kSecCodeInfoMainExecutable as String] as? URL, executable.isFileURL
        else { throw Failure.unsupported }
        let signer: String
        if let team = info[kSecCodeInfoTeamIdentifier as String] as? String, !team.isEmpty {
            signer = "team-" + team
        } else {
            guard satisfies("anchor apple") else { throw Failure.unsupported }
            signer = "apple"
        }
        return Self(identifier: identifier, signer: signer, executable: executable.resolvingSymlinksInPath())
    }

    func applicationId(bundle: String, executableURL: URL?) throws -> String {
        guard identifier == bundle, executableURL?.resolvingSymlinksInPath().path == executable.path
        else { throw Failure.unsupported }
        return digest("app-v1", identifier, signer, executable.path)
    }
}

// A later process can reuse both a PID and a window number. Keep kernel launch time in
// the ephemeral window token only, so restarting the same signed app invalidates old windows.
struct ProcessGeneration: Equatable, Codable {
    let pid: pid_t
    let seconds, microseconds: UInt64

    static func current(_ pid: pid_t) throws -> Self {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_pid == pid, info.pbi_start_tvsec > 0 else { throw Failure.lost }
        return Self(pid: pid, seconds: info.pbi_start_tvsec, microseconds: info.pbi_start_tvusec)
    }

    // Route the recheck to a single PID without publishing it or checking unrelated signatures.
    static func prefix(_ applicationId: String, pid: pid_t) -> String {
        digest("process-v1", applicationId, String(pid))
    }

    func windowToken(_ applicationId: String, window: CGWindowID) -> String {
        Self.prefix(applicationId, pid: pid) + digest("window-v1", applicationId, String(pid),
                                                        String(seconds), String(microseconds), String(window))
    }
}
