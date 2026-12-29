import AppKit
import ScreenCaptureKit

struct ApplicationTarget: Codable, Equatable {
    let applicationId, windowId: String
}

struct ApplicationChoice: Encodable {
    struct Item: Encodable {
        let id, title: String
    }
    let id, name: String
    let windows: [Item]
    var needsOpen: Bool? = nil
}

// Only bounded local labels leave the helper. Never truncate a query before matching it.
func localLabel(_ text: String, limit: Int) -> String {
    var result = ""
    var length = 0
    for scalar in text.unicodeScalars {
        length += scalar.utf16.count
        if length > limit { break }
        switch scalar.properties.generalCategory {
        case .control, .format, .lineSeparator, .paragraphSeparator: result.append(" ")
        default: result.unicodeScalars.append(scalar)
        }
    }
    return result.trimmingCharacters(in: .whitespacesAndNewlines)
}

struct ApplicationCandidate {
    let pid: pid_t
    let name, bundle: String

    enum Search {
        case exact(String)
        case binding(ApplicationTarget)
    }

    func displayName() throws -> String {
        let label = localLabel(name.isEmpty ? bundle : name, limit: 128)
        guard !label.isEmpty else { throw Failure.lost }
        return label
    }

    static func isExternal(_ bundle: String) -> Bool {
        let id = bundle.lowercased()
        return id != "com.actspace.desktop" && !id.hasPrefix("com.actspace.desktop.")
    }

    static func unique(_ search: Search, in apps: [Self]) throws -> Self {
        let matches = apps.filter { app in
            guard app.pid > 0, app.pid != getpid(), isExternal(app.bundle) else { return false }
            switch search {
            case .exact(let text):
                let query = text.lowercased()
                return !query.isEmpty && (query == app.name.lowercased() || query == app.bundle.lowercased())
            case .binding(let target):
                return target.windowId.hasPrefix(ProcessGeneration.prefix(target.applicationId, pid: app.pid))
            }
        }
        if case .exact = search, matches.isEmpty { throw Failure.missing }
        guard matches.count == 1, let app = matches.first else { throw Failure.lost }
        guard !app.bundle.isEmpty else { throw Failure.unsupported }
        return app
    }
}

struct ApplicationInstance {
    let id: String
    let generation: ProcessGeneration
    let app: ApplicationCandidate

    func token(for window: Window, bundle: String) -> String? {
        guard window.pid == generation.pid, bundle == app.bundle, window.id > 0,
              window.layer == 0, window.alpha > 0, (try? Geometry(window.rect)) != nil else { return nil }
        return generation.windowToken(id, window: window.id)
    }

    func verify(_ target: ApplicationTarget, pid: pid_t, window: CGWindowID, bundle: String) throws {
        guard id == target.applicationId, generation.pid == pid, app.bundle == bundle,
              generation.windowToken(id, window: window) == target.windowId else { throw Failure.lost }
    }
}

@MainActor
enum ApplicationResolver {
    private struct Match {
        let instance: ApplicationInstance
        let windows: [(token: String, item: SCWindow)]
    }

    static func resolve(_ query: String) async throws -> ApplicationChoice {
        guard !query.isEmpty, localLabel(query, limit: 128) == query else { throw Failure.invalid }
        try SystemPermissions().requireBoth()
        let match: Match
        do {
            match = try await lookup(.exact(query))
        } catch Failure.missing {
            return try InstalledApplication.find(query).choice
        }
        let name = try match.instance.app.displayName()
        return ApplicationChoice(id: match.instance.id, name: name, windows: match.windows.map {
            .init(id: $0.token, title: localLabel($0.item.title ?? "", limit: 256))
        }, needsOpen: match.windows.isEmpty ? true : nil)
    }

    static func open(_ query: String, expected: String, bringToFront: Bool) async throws -> ApplicationChoice {
        let proposal = try await resolve(query)
        guard proposal.id == expected else { throw Failure.lost }
        if !proposal.windows.isEmpty && !bringToFront { return proposal }
        let installed = try InstalledApplication.find(query)
        guard installed.choice.id == expected else { throw Failure.lost }
        try Task.checkCancellation()
        try SystemPermissions().requireBoth()
        let config = NSWorkspace.OpenConfiguration()
        // This is the only activation request on the cold/reopen path.
        config.activates = bringToFront
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        let app: NSRunningApplication
        do {
            app = try await NSWorkspace.shared.openApplication(at: installed.url, configuration: config)
        } catch { throw Failure.noWindow }
        // Reopen is sent once. Only poll window metadata, never replay a launch or an input.
        for attempt in 0..<6 {
            try await Task.sleep(nanoseconds: attempt == 0 ? 250_000_000 : 1_000_000_000)
            guard !app.isTerminated else { throw Failure.lost }
            if app.activationPolicy != .regular { continue }
            let current = try await resolve(installed.bundle)
            guard current.id == expected else { throw Failure.lost }
            if !current.windows.isEmpty { return current }
        }
        throw Failure.noWindow
    }

    static func bind(_ target: ApplicationTarget) async throws -> (SCContentFilter, ApplicationInstance) {
        let match = try await lookup(.binding(target))
        guard let item = match.windows.first(where: { $0.token == target.windowId })?.item
        else { throw Failure.lost }
        return (SCContentFilter(desktopIndependentWindow: item), match.instance)
    }

    // Proposal, bounded reopen checks and binding only. Linear in running apps and visible windows;
    // verify just the matching process and never read another window's title.
    private static func lookup(_ search: ApplicationCandidate.Search) async throws -> Match {
        try SystemPermissions().requireBoth()
        let running = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated && $0.activationPolicy == .regular }
        let candidate = try ApplicationCandidate.unique(search, in: running.map {
            .init(pid: $0.processIdentifier, name: $0.localizedName ?? "", bundle: $0.bundleIdentifier ?? "")
        })
        let pid = candidate.pid
        guard let app = running.first(where: { $0.processIdentifier == pid }) else { throw Failure.lost }
        let generation = try ProcessGeneration.current(pid)
        let signature = try ApplicationSignature.verified(pid: pid)
        let id = try signature.applicationId(bundle: candidate.bundle, executableURL: app.executableURL)
        if case .binding(let target) = search, id != target.applicationId { throw Failure.lost }
        let instance = ApplicationInstance(id: id, generation: generation, app: candidate)

        let content: SCShareableContent
        try SystemPermissions().requireBoth()
        do {
            content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        } catch {
            throw Capture.screenError(error)
        }
        try Task.checkCancellation()
        try SystemPermissions().requireBoth()
        guard !app.isTerminated, app == NSRunningApplication(processIdentifier: pid),
              generation == (try ProcessGeneration.current(pid)) else { throw Failure.lost }
        var visible: [CGWindowID: Window] = [:]
        for window in try Window.visible() where window.pid == pid { visible[window.id] = window }
        var matches: [(String, SCWindow)] = []
        for item in content.windows where item.isOnScreen && item.windowLayer == 0 {
            guard let owner = item.owningApplication, owner.processID == pid,
                  let window = visible.removeValue(forKey: item.windowID),
                  let token = instance.token(for: window, bundle: owner.bundleIdentifier) else { continue }
            guard matches.count < 32 else { throw Failure.unavailable }
            matches.append((token, item))
        }
        return Match(instance: instance, windows: matches)
    }
}
