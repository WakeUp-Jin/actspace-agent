import AppKit
import Darwin

signal(SIGPIPE, SIG_IGN)
if CommandLine.arguments.dropFirst() == ["--release-monitor"] {
    ReleaseMonitor.run()
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let session = MainActor.assumeIsolated { Session() }
let signals = [SIGTERM, SIGINT, SIGHUP].map { code -> DispatchSourceSignal in
    signal(code, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: code, queue: .main)
    source.setEventHandler { MainActor.assumeIsolated { session.shutdown() } }
    source.resume()
    return source
}

DispatchQueue.global(qos: .userInitiated).async {
    readLines { data in
        guard let request = try? JSONDecoder().decode(Request.self, from: data) else { return false }
        DispatchQueue.main.sync { session.receive(request) }
        return true
    }
    DispatchQueue.main.async { session.shutdown() }
}
app.run()
