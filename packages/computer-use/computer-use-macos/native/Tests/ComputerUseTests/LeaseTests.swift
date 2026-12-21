import Darwin
import Foundation
import Testing
@testable import ActSpaceComputerUse

struct LeaseTests {
    @Test func unsafeAndBusyLocksFailClosed() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("lease")
        let link = root.appendingPathComponent("symlink")
        let first = try DesktopLease(path: file.path)
        try withExtendedLifetime(first) {
            #expect(throws: Failure.busy) { try DesktopLease(path: file.path) }
            try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
            #expect(throws: Failure.disconnected) { try DesktopLease(path: link.path) }
        }
    }

    @Test func independentMonitorsExcludeDifferentHomesAndRecoverAfterCrash() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let binary = package.appendingPathComponent(".build/debug/ActSpaceComputerUse")
        func launch(home: String, expecting: UInt8) throws -> (Process, Pipe) {
            let process = Process()
            let input = Pipe()
            let output = Pipe()
            process.executableURL = binary
            process.arguments = ["--release-monitor"]
            process.environment = ["ACTSPACE_HOME": home, "TMPDIR": home, "HOME": home]
            process.standardInput = input
            process.standardOutput = output
            try process.run()
            let result = try output.fileHandleForReading.read(upToCount: 1)?.first
            if result != expecting {
                try? input.fileHandleForWriting.close()
                process.waitUntilExit()
                Issue.record("unexpected lock status")
                throw Failure.disconnected
            }
            return (process, input)
        }
        let (first, pipe) = try launch(home: "/tmp/isolated-a", expecting: 1)
        defer { try? pipe.fileHandleForWriting.close() }
        let (second, _) = try launch(home: "/tmp/isolated-b", expecting: 2)
        second.waitUntilExit()
        try verifyPassiveProbe(whileLockedAt: binary)
        #expect(first.isRunning)
        #expect(kill(first.processIdentifier, SIGKILL) == 0)
        first.waitUntilExit()
        let (third, eof) = try launch(home: "/tmp/isolated-b", expecting: 1)
        try eof.fileHandleForWriting.close()
        third.waitUntilExit()
        #expect(third.terminationStatus == 0)
        let production = try ReleaseMonitor(executable: binary, onExit: {})
        try production.notify(UpEvent(pid: getpid(), release: nil, route: .foreground))
        production.close()
        _ = try DesktopLease(path: DesktopLease.path())
    }

    // Run the same bundled program with only a passive request. Do not assume either TCC setting.
    private func verifyPassiveProbe(whileLockedAt binary: URL) throws {
        let probe = Process()
        let input = Pipe()
        let output = Pipe()
        probe.executableURL = binary
        probe.environment = [:]
        probe.standardInput = input
        probe.standardOutput = output
        try probe.run()
        try input.fileHandleForWriting.write(contentsOf: Data("{\"id\":1,\"op\":\"permissions\"}\n".utf8))
        try input.fileHandleForWriting.close()
        probe.waitUntilExit()
        let data = try #require(try output.fileHandleForReading.readToEnd())
        let reply = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(Set(reply.keys) == ["id", "accessibility", "screenRecording"])
        #expect(reply["accessibility"] is Bool && reply["screenRecording"] is Bool)
    }

    @Test func abruptEOFRecoversOnlyTheLastArmedRelease() throws {
        func line(_ release: Release?) throws -> Data {
            try JSONEncoder().encode(UpEvent(pid: 42, release: release, route: .foreground))
        }
        let start = Release.mouse(CGPoint(x: -10, y: 20), false, 1)
        let end = Release.mouse(CGPoint(x: -20, y: 40), false, 1)
        let held = try [line(start), line(end)]
        let released = try held + [line(nil)]
        for records in [held, held + [Data("{".utf8)], released, try [line(.key(42))]] {
            var recovery: [Release] = []
            ReleaseMonitor.recover(read: { accept in
                for record in records where !accept(record) { break }
            }, release: { record in
                if let release = record.release { recovery.append(release) }
            })
            if records == released { #expect(recovery.isEmpty) }
            else if records.count == 1 { #expect(recovery == [.key(42)]) }
            else { #expect(recovery == [end]) }
        }
    }

    @Test func monitorCarriesOnlyReleaseData() throws {
        let record = UpEvent(pid: 42, release: .mouse(CGPoint(x: -200.25, y: 31), false, 1), route: .foreground)
        let encoded = try JSONEncoder().encode(record)
        #expect(encoded.count + 1 < PIPE_BUF)
        let decoded = try JSONDecoder().decode(UpEvent.self, from: encoded)
        #expect(decoded.pid == record.pid)
        #expect(decoded.release == record.release)
        let disarmed = try JSONEncoder().encode(UpEvent(pid: 42, release: nil, route: .foreground))
        let settled = try JSONDecoder().decode(UpEvent.self, from: disarmed)
        #expect(settled.release == nil)
        // A damaged record with no route cannot default to a system-wide release.
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(UpEvent.self, from: Data("{\"pid\":42}".utf8))
        }
    }
}
