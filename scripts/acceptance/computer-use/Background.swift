import AppKit

// Private values live only in memory. No input monitor, pasteboard item or app title.
struct DesktopSample {
    let frontmost: pid_t?
    let pointer: CGPoint
    let pasteboard: Int

    @MainActor static func read() -> DesktopSample {
        DesktopSample(frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier,
                      pointer: NSEvent.mouseLocation, pasteboard: NSPasteboard.general.changeCount)
    }
}

struct Baseline {
    private let start: DesktopSample
    private var pointerChanged = false
    private var focusChanged = false
    private var pasteboardChanged = false
    private var focusKnown: Bool
    private var samples = 0

    init(_ sample: DesktopSample) {
        start = sample
        focusKnown = sample.frontmost != nil
    }

    // Sticky deltas at each fixture event / status, including transient deviations
    // if observed. No polling, system input collection or history scan.
    mutating func observe(_ sample: DesktopSample) -> [String: Any] {
        samples += 1
        focusKnown = focusKnown && sample.frontmost != nil
        focusChanged = focusChanged || sample.frontmost != start.frontmost
        pointerChanged = pointerChanged || sample.pointer != start.pointer
        pasteboardChanged = pasteboardChanged || sample.pasteboard != start.pasteboard
        return ["samples": samples, "focusKnown": focusKnown, "focusChanged": focusChanged,
                "pointerChanged": pointerChanged, "pasteboardChanged": pasteboardChanged]
    }
}

// LaunchServices can reject FIFOs passed via open --stdin/--stdout. Connect
// only to private pipes outside protected directories, before starting AppKit.
func connectBackgroundPipes(_ role: String, _ path: String) -> Bool {
    let directory = URL(fileURLWithPath: path, isDirectory: true)
    guard directory.lastPathComponent.hasPrefix("actspace-fixture-") else { return false }
    func attach(_ name: String, _ mode: Int32, _ target: Int32) -> Bool {
        let path = directory.appendingPathComponent("\(role).\(name)").path
        let descriptor = open(path, mode | O_NOFOLLOW | O_NONBLOCK)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var value = stat()
        guard fstat(descriptor, &value) == 0, (value.st_mode & S_IFMT) == S_IFIFO,
              value.st_uid == getuid(), value.st_mode & 0o077 == 0 else { return false }
        return fcntl(descriptor, F_SETFL, 0) == 0 && dup2(descriptor, target) == target
    }
    return attach("commands", O_RDONLY, STDIN_FILENO) && attach("events", O_WRONLY, STDOUT_FILENO)
}
