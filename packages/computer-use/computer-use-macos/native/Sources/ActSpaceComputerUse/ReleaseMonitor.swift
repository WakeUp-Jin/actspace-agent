import Darwin
import Foundation

// Use the operating system's per-user directory, independent of HOME, TMPDIR and ACTSPACE_HOME.
// Keep the inode in place. flock is released by the kernel even after a crash.
final class DesktopLease {
    private let fd: Int32

    static func path() throws -> String {
        var path = [CChar](repeating: 0, count: Int(PATH_MAX))
        let length = confstr(_CS_DARWIN_USER_TEMP_DIR, &path, path.count)
        guard length > 0, length <= path.count else { throw Failure.disconnected }
        return String(cString: path) + "/actspace-computer-use-v1.lock"
    }

    init(path: String) throws {
        let file = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0o600)
        guard file >= 0 else { throw Failure.disconnected }
        var info = stat()
        guard fstat(file, &info) == 0, info.st_uid == getuid(), info.st_nlink == 1,
              info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0
        else { close(file); throw Failure.disconnected }
        guard flock(file, LOCK_EX | LOCK_NB) == 0 else {
            let code: Failure = errno == EWOULDBLOCK ? .busy : .disconnected
            close(file)
            throw code
        }
        fd = file
    }

    deinit { close(fd) }
}

final class ReleaseMonitor {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()

    init(executable: URL = URL(fileURLWithPath: CommandLine.arguments[0]), onExit: @escaping () -> Void) throws {
        process.executableURL = executable
        process.arguments = ["--release-monitor"]
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { _ in DispatchQueue.main.async { onExit() } }
        try process.run()
        let byte = try output.fileHandleForReading.read(upToCount: 1)?.first
        guard byte == 1 else { throw byte == 2 ? Failure.busy : Failure.disconnected }
    }

    func notify(_ up: UpEvent) throws {
        var data = try JSONEncoder().encode(up)
        data.append(10)
        // Each armed release fits in one atomic pipe write. EOF after SIGKILL still delivers it.
        guard data.count <= PIPE_BUF, process.isRunning,
              data.withUnsafeBytes({ write(input.fileHandleForWriting.fileDescriptor, $0.baseAddress, $0.count) }) == data.count
        else { throw Failure.disconnected }
    }

    func close() {
        try? input.fileHandleForWriting.close()
        process.waitUntilExit()
    }

    static func run() {
        do {
            let lease = try DesktopLease(path: DesktopLease.path())
            withExtendedLifetime(lease) {
                FileHandle.standardOutput.write(Data([1]))
                recover(read: readLines, release: { held in
                    if let event = held.make() { try? held.post(event) }
                }, drain: { interval in
                    // postToPid has no receipt. Exiting immediately can drop the
                    // last up. Keep the sender and lease alive only on shutdown.
                    Thread.sleep(forTimeInterval: interval)
                })
            }
        } catch {
            FileHandle.standardOutput.write(Data([(error as? Failure) == .busy ? 2 : 0]))
        }
    }

    static func recover(read: ((Data) -> Bool) -> Void, release: (UpEvent) -> Void,
                        now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
                        drain: (TimeInterval) -> Void = { _ in }) {
        var held: UpEvent?
        var lastRelease: TimeInterval?
        read { data in
            guard let record = try? JSONDecoder().decode(UpEvent.self, from: data) else { return false }
            if record.release == nil && held?.release != nil { lastRelease = now() }
            held = record
            return true
        }
        if let held, held.release != nil {
            release(held)
            lastRelease = now()
        }
        if let lastRelease {
            let remaining = 0.15 - max(0, now() - lastRelease)
            if remaining > 0 { drain(remaining) }
        }
    }
}
