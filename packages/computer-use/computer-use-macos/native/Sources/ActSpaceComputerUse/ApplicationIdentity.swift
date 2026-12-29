import CoreGraphics
import CryptoKit
import Darwin
import Foundation
import LightweightCodeRequirements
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

    static func verified(pid: pid_t, validate: (SecCode, SecRequirement) -> OSStatus = {
        SecCodeCheckValidity($0, [], $1)
    }) throws -> Self {
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid: pid] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest
        else { throw Failure.lost }

        var code: SecStaticCode?
        guard SecCodeCopyStaticCode(guest, [], &code) == errSecSuccess, let code else { throw Failure.unsupported }
        do {
            return try verified(code) { validate(guest, $0) }
        } catch Failure.changed {
            // An updater may have replaced the bundle under a still-running process.
            // Only on this specific error, independently validate disk and kernel identities.
            var path: CFURL?
            guard SecCodeCopyPath(code, [], &path) == errSecSuccess, let path,
                  let installed = try? installed(at: path as URL),
                  installed.matchesRunningProcess(pid) else { throw Failure.changed }
            return installed
        }
    }

    // Called only during proposal/bind. The resolver also requires a stable process
    // generation and matches the canonical executable and bundle before issuing a token.
    func matchesRunningProcess(_ pid: pid_t) -> Bool {
        var name = mach_port_name_t()
        guard pid > 0, task_name_for_pid(mach_task_self_, pid, &name) == KERN_SUCCESS else { return false }
        defer { mach_port_deallocate(mach_task_self_, name) }
        var token = audit_token_t()
        let words = MemoryLayout<audit_token_t>.size / MemoryLayout<integer_t>.size
        var count = mach_msg_type_number_t(words)
        let status = withUnsafeMutablePointer(to: &token) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: words) {
                task_info(name, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count)
            }
        }
        guard status == KERN_SUCCESS, count == words, let task = SecTaskCreateWithAuditToken(nil, token)
        else { return false }
        do {
            let requirement: ProcessCodeRequirement
            if signer == "apple" {
                requirement = try .allOf {
                    SigningIdentifier(identifier)
                    ProcessCodeSigningFlags.isSuperset(of: [.isDynamicallyValid, .isSigned])
                    ValidationCategory(.platform)
                }
            } else {
                guard signer.hasPrefix("team-"), signer.count > 5 else { return false }
                requirement = try .allOf {
                    SigningIdentifier(identifier)
                    TeamIdentifier(String(signer.dropFirst(5)))
                    ProcessCodeSigningFlags.isSuperset(of: [.isDynamicallyValid, .isSigned])
                    ValidationCategory.in(.developerID, .appStore)
                }
            }
            return try SecTaskValidateForRequirement(task: task, requirement: requirement)
        } catch { return false }
    }

    static func installed(at url: URL) throws -> Self {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess,
              let code else { throw Failure.unsupported }
        return try verified(code) { SecStaticCodeCheckValidity(code, [], $0) }
    }

    static func checkStatus(_ status: OSStatus) throws -> Bool {
        if status == errSecCSStaticCodeChanged { throw Failure.changed }
        return status == errSecSuccess
    }

    private static func verified(_ code: SecStaticCode, check: (SecRequirement) -> OSStatus) throws -> Self {
        func satisfies(_ expression: String) throws -> Bool {
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(expression as CFString, [], &requirement) == errSecSuccess,
                  let requirement else { return false }
            return try checkStatus(check(requirement))
        }

        var information: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard try satisfies("anchor apple generic"),
              SecCodeCopySigningInformation(code, flags, &information) == errSecSuccess,
              let info = information as? [String: Any],
              let identifier = info[kSecCodeInfoIdentifier as String] as? String, !identifier.isEmpty,
              let executable = info[kSecCodeInfoMainExecutable as String] as? URL, executable.isFileURL
        else { throw Failure.unsupported }
        let signer: String
        if let team = info[kSecCodeInfoTeamIdentifier as String] as? String, !team.isEmpty {
            signer = "team-" + team
        } else {
            guard try satisfies("anchor apple") else { throw Failure.unsupported }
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
