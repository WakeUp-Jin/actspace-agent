import CoreGraphics
import Foundation
import Security
import Testing
@testable import ActSpaceComputerUse

struct ApplicationTests {
    private let app = ApplicationCandidate(pid: 70, name: "Example Editor", bundle: "org.example.Editor")
    private let generation = ProcessGeneration(pid: 70, seconds: 1_200, microseconds: 100)
    private let id = String(repeating: "a", count: 64)

    @MainActor @Test func preflightNeverPromptsAndExplicitRequestReadsBackOnlyEffectiveAccess() async throws {
        for input in [false, true] {
            for screen in [false, true] {
                let state = await SystemPermissions.resolve(nil, read: {
                    SystemPermissions(check: { $0 == .accessibility ? input : screen })
                }, present: { _, _ in Issue.record("Passive check must not open settings") })
                #expect(state.accessibility == input)
                #expect(state.screenRecording == screen)
                if !screen { #expect(throws: Failure.screen) { try state.requireBoth() } }
                else if !input { #expect(throws: Failure.input) { try state.requireBoth() } }
                else { try state.requireBoth() }
            }
        }
        for permission in [Permission.accessibility, .screenRecording] {
            var opened: [URL] = []
            let denied = await SystemPermissions.resolve(permission, read: { SystemPermissions(check: { _ in false }) },
                                                          present: { _, pane in opened.append(pane) })
            #expect(!denied.accessibility && !denied.screenRecording)
            let expected = permission == .accessibility ? "Privacy_Accessibility" : "Privacy_ScreenCapture"
            #expect(opened.map(\.query) == [expected])
            var effective: Permission?
            let read = { SystemPermissions(check: { $0 == effective }) }
            let granted = await SystemPermissions.resolve(permission, read: read, present: { request, _ in effective = request })
            #expect(granted.accessibility == (permission == .accessibility))
            #expect(granted.screenRecording == (permission == .screenRecording))
            let repeatRequest = await SystemPermissions.resolve(permission, read: read, present: { _, _ in
                Issue.record("Already granted: no guide or Settings")
            })
            #expect(repeatRequest[permission])
        }
    }

    @Test func onlyReturnFromTheNewlyOpenedPermissionPageAfterGrant() {
        for permission in [Permission.accessibility, .screenRecording] {
            let title = permission == .screenRecording ? "录屏与系统录音" : "辅助功能"
            for opened in [false, true] {
                var page = PermissionPage(permission: permission, openedNewSettings: opened)
                #expect(!page.canReturn(granted: true, settingsActive: true, windows: [10], title: title))
                let followed = page.follow(10)
                let switched = page.follow(11)
                #expect(followed && !switched)
                #expect(page.canReturn(granted: true, settingsActive: true, windows: [10], title: title) == opened)
                #expect(!page.canReturn(granted: false, settingsActive: true, windows: [10], title: title))
                #expect(!page.canReturn(granted: true, settingsActive: false, windows: [10], title: title))
                #expect(!page.canReturn(granted: true, settingsActive: true, windows: [11], title: title))
                #expect(!page.canReturn(granted: true, settingsActive: true, windows: [10, 11], title: title))
                #expect(!page.canReturn(granted: true, settingsActive: true, windows: [10], title: nil))
                #expect(!page.canReturn(granted: true, settingsActive: true, windows: [10], title: "隐私与安全性"))
            }
        }
    }

    @Test func bindingRequiresExactTargetAndPresentationNeverEnablesGlobalInput() throws {
        func request(_ json: String) throws -> Request { try JSONDecoder().decode(Request.self, from: Data(json.utf8)) }
        let target = #""target":{"applicationId":"a","windowId":"w"}"#
        #expect(try request(#"{"id":1,"op":"bind","mode":"background",\#(target)}"#).selectionMode() == .background)
        #expect(try request(#"{"id":1,"op":"select","mode":"foreground"}"#).selectionMode() == .foreground)
        let visible = try request(#"{"id":1,"op":"bind","mode":"background","bringToFront":true,"sessionFeedback":true,\#(target)}"#)
        #expect(try visible.selectionMode() == .background)
        #expect(visible.bringToFront == true && visible.sessionFeedback == true)
        for json in [
            #"{"id":1,"op":"select","mode":"background","bringToFront":true}"#,
            #"{"id":1,"op":"select","mode":"foreground","sessionFeedback":true}"#,
            #"{"id":1,"op":"bind","mode":"background"}"#,
            #"{"id":1,"op":"select","mode":"background",\#(target)}"#,
            #"{"id":1,"op":"bind","mode":"foreground",\#(target)}"#,
            #"{"id":1,"op":"select","mode":"background","request":"accessibility"}"#,
        ] {
            #expect(throws: Failure.invalid) { try request(json).selectionMode() }
        }
        #expect(throws: DecodingError.self) { try request(#"{"id":1,"op":"permissions","request":"both"}"#) }
    }

    @Test func onlyOneExactExternalApplicationMayMatch() throws {
        let other = ApplicationCandidate(pid: 72, name: "Editor", bundle: "org.example.Other")
        for query in ["Example Editor", "example editor", "org.example.Editor", "ORG.EXAMPLE.EDITOR"] {
            #expect(try ApplicationCandidate.unique(.exact(query), in: [app, other]).pid == app.pid)
        }
        for query in ["", "Example", " Editor", "example.*", "org.example"] {
            #expect(throws: Failure.missing) { try ApplicationCandidate.unique(.exact(query), in: [app, other]) }
        }
        let duplicate = ApplicationCandidate(pid: 73, name: app.name, bundle: "org.impersonator")
        #expect(throws: Failure.lost) { try ApplicationCandidate.unique(.exact(app.name), in: [app, duplicate]) }
        for bundle in ["com.actspace.desktop", "com.actspace.desktop.dev.w123", "COM.ACTSPACE.DESKTOP"] {
            let own = ApplicationCandidate(pid: 74, name: "ActSpace", bundle: bundle)
            #expect(throws: Failure.missing) { try ApplicationCandidate.unique(.exact(own.name), in: [own]) }
        }
    }

    @Test func actualRunningSignatureIsCheckedAgainstBundleAndExecutable() throws {
        // This isolated, Apple-signed utility has no window. It neither captures nor posts events.
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sleep")
        child.arguments = ["30"]
        try child.run()
        defer { child.terminate(); child.waitUntilExit() }
        let signature = try ApplicationSignature.verified(pid: child.processIdentifier)
        let key = try signature.applicationId(bundle: "com.apple.sleep", executableURL: child.executableURL)
        #expect(key.count == 64)
        let repeated = try ApplicationSignature.verified(pid: child.processIdentifier)
        #expect(try repeated.applicationId(bundle: signature.identifier, executableURL: child.executableURL) == key)
        #expect(throws: Failure.unsupported) { try signature.applicationId(bundle: "other", executableURL: child.executableURL) }
        #expect(throws: Failure.unsupported) {
            try signature.applicationId(bundle: signature.identifier, executableURL: URL(fileURLWithPath: "/bin/ls"))
        }
        let other = ApplicationSignature(identifier: signature.identifier, signer: "team-B", executable: signature.executable)
        #expect(try other.applicationId(bundle: signature.identifier, executableURL: child.executableURL) != key)
        let start = try ProcessGeneration.current(child.processIdentifier)
        #expect(try ProcessGeneration.current(child.processIdentifier) == start)
    }

    @Test func rejectsMismatchedOwnersWindowsAndReusedProcessIds() throws {
        let instance = ApplicationInstance(id: id, generation: generation, app: app)
        let rect = CGRect(x: 0, y: 0, width: 600, height: 520)
        let window = Window(id: 9, pid: 70, layer: 0, rect: rect, alpha: 1)
        let token = try #require(instance.token(for: window, bundle: app.bundle))
        #expect(token.count == 128)
        let binding = ApplicationTarget(applicationId: id, windowId: token)
        #expect(try ApplicationCandidate.unique(.binding(binding), in: [app]).pid == app.pid)
        try instance.verify(binding, pid: 70, window: 9, bundle: app.bundle)
        #expect(throws: Failure.lost) { try instance.verify(binding, pid: 70, window: 19, bundle: app.bundle) }
        #expect(throws: Failure.lost) { try instance.verify(binding, pid: 71, window: 9, bundle: app.bundle) }
        #expect(throws: Failure.lost) { try instance.verify(binding, pid: 70, window: 9, bundle: "other") }
        let newProcess = ProcessGeneration(pid: 70, seconds: 1_200, microseconds: 101)
        let replacement = ApplicationInstance(id: id, generation: newProcess, app: app)
        #expect(throws: Failure.lost) { try replacement.verify(binding, pid: 70, window: 9, bundle: app.bundle) }
        let newApp = ApplicationInstance(id: "other", generation: generation, app: app)
        #expect(throws: Failure.lost) { try newApp.verify(binding, pid: 70, window: 9, bundle: app.bundle) }
        #expect(instance.token(for: window, bundle: "other") == nil)
        for invalid in [
            Window(id: 9, pid: 71, layer: 0, rect: rect, alpha: 1),
            Window(id: 9, pid: 70, layer: 1, rect: rect, alpha: 1),
            Window(id: 9, pid: 70, layer: 0, rect: rect, alpha: 0),
            Window(id: 9, pid: 70, layer: 0, rect: .zero, alpha: 1),
        ] {
            #expect(instance.token(for: invalid, bundle: app.bundle) == nil)
        }
    }

    @Test func titlesAreBoundedByUTF16AndDoNotExposePrivateMetadata() throws {
        #expect(localLabel("  \n绘图\u{202e}测试\t", limit: 128) == "绘图 测试")
        #expect(localLabel("A😀", limit: 2) == "A")
        #expect(localLabel(String(repeating: "😀", count: 200), limit: 256).utf16.count == 256)
        let item = ApplicationChoice.Item(id: generation.windowToken(id, window: 9), title: "Example")
        let reply = Response(id: 1, application: .init(id: id, name: app.name, windows: [item]))
        let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(reply)) as? [String: Any])
        let application = try #require(json["application"] as? [String: Any])
        let windows = try #require(application["windows"] as? [[String: Any]])
        #expect(Set(json.keys) == ["id", "application"])
        #expect(Set(application.keys) == ["id", "name", "windows"])
        #expect(Set(windows[0].keys) == ["title", "id"])
    }
}

extension ApplicationTests {
    @Test func selectionRejectsLaunchAuthorizationInsteadOfOpeningPicker() throws {
        let data = Data(#"{"id":1,"op":"select","mode":"background","applicationId":"injected"}"#.utf8)
        let request = try JSONDecoder().decode(Request.self, from: data)
        #expect(throws: Failure.invalid) { try request.selectionMode() }
    }
}

extension ApplicationTests {
    @Test func changedSignatureIsDistinctFromUntrustedCode() throws {
        #expect(throws: Failure.changed) { try ApplicationSignature.checkStatus(errSecCSStaticCodeChanged) }
        #expect(try !ApplicationSignature.checkStatus(errSecCSUnsigned))
        #expect(try ApplicationSignature.checkStatus(errSecSuccess))
    }

    @Test func updateWhileRunningCanPreserveVerifiedIdentityButOtherErrorsCannot() throws {
        // Simulate Chrome's specific validation error. Both the new on-disk signature and
        // the process requirement are evaluated by macOS, without Chrome, TCC or a window.
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sleep")
        child.arguments = ["30"]
        try child.run()
        defer { child.terminate(); child.waitUntilExit() }
        let pid = child.processIdentifier
        let original = try ApplicationSignature.verified(pid: pid)
        for failure in [errSecCSUnsigned, errSecCSReqFailed, errSecCSInfoPlistFailed] {
            #expect(throws: Failure.unsupported) { try ApplicationSignature.verified(pid: pid) { _, _ in failure } }
        }
        let updated = try ApplicationSignature.verified(pid: pid) { _, _ in errSecCSStaticCodeChanged }
        let other = try ApplicationSignature.installed(at: URL(fileURLWithPath: "/bin/ls"))
        let otherTeam = ApplicationSignature(identifier: original.identifier, signer: "team-OTHER12345", executable: original.executable)
        #expect(!other.matchesRunningProcess(pid))
        #expect(!otherTeam.matchesRunningProcess(pid))
        #expect(!updated.matchesRunningProcess(0))
        let id = try original.applicationId(bundle: original.identifier, executableURL: child.executableURL)
        #expect(try updated.applicationId(bundle: original.identifier, executableURL: child.executableURL) == id)
        #expect(throws: Failure.unsupported) {
            try updated.applicationId(bundle: original.identifier, executableURL: URL(fileURLWithPath: "/bin/ls"))
        }
    }

    @Test @MainActor func signedApplicationDiscoveryDoesNotLaunchOrAcceptPaths() throws {
        for query in ["/Applications/Finder.app", "../Calculator", "file:Calculator", "https://example.com", ".."] {
            #expect(throws: Failure.missing) { try InstalledApplication.find(query) }
        }
        let app = try InstalledApplication.find("Calculator")
        #expect(app.bundle == "com.apple.calculator")
        #expect(app.choice.needsOpen == true)
        #expect(app.choice.windows.isEmpty)
        #expect(app.choice.id.count == 64)
    }
}
