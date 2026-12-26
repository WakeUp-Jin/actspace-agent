import AppKit

// No user-supplied path, URL scheme, argument or document is accepted.
struct InstalledApplication {
    let url: URL
    let bundle: String
    let choice: ApplicationChoice

    @MainActor
    static func find(_ query: String) throws -> Self {
        guard !query.isEmpty, !query.contains("/"), !query.contains(":"),
              query != ".", query != ".." else { throw Failure.missing }
        let manager = FileManager.default
        let roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                     manager.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path]
        let byName = roots.map { URL(fileURLWithPath: $0).appendingPathComponent(query + ".app") }
        let workspace = NSWorkspace.shared
        let byIdentifier = workspace.urlsForApplications(withBundleIdentifier: query)
        let byProcess = workspace.runningApplications.compactMap { app -> URL? in
            guard !app.isTerminated, app.activationPolicy == .regular,
                  app.localizedName?.lowercased() == query.lowercased() ||
                  app.bundleIdentifier?.lowercased() == query.lowercased() else { return nil }
            return app.bundleURL
        }
        let urls = Set((byName + byIdentifier + byProcess).filter { $0.isFileURL && manager.fileExists(atPath: $0.path) }
            .map { $0.resolvingSymlinksInPath().standardizedFileURL.path })
        guard urls.count == 1, let path = urls.first else { throw Failure.missing }
        let url = URL(fileURLWithPath: path)
        guard url.pathExtension.lowercased() == "app", let app = Bundle(url: url),
              let bundle = app.bundleIdentifier, !bundle.isEmpty, ApplicationCandidate.isExternal(bundle),
              app.object(forInfoDictionaryKey: "CFBundlePackageType") as? String == "APPL",
              app.object(forInfoDictionaryKey: "LSBackgroundOnly") as? Bool != true,
              app.object(forInfoDictionaryKey: "LSUIElement") as? Bool != true
        else { throw Failure.unsupported }
        let name = (app.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (app.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? bundle
        guard [name, bundle, url.deletingPathExtension().lastPathComponent].contains(where: {
            $0.lowercased() == query.lowercased()
        }) else { throw Failure.missing }
        let signature = try ApplicationSignature.installed(at: url)
        let id = try signature.applicationId(bundle: bundle, executableURL: app.executableURL)
        return Self(url: url, bundle: bundle,
                    choice: ApplicationChoice(id: id, name: localLabel(name, limit: 128), windows: [], needsOpen: true))
    }
}
