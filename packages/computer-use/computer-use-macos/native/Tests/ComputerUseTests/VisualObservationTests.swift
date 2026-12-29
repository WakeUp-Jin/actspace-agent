import CoreGraphics
import Testing
@testable import ActSpaceComputerUse

@MainActor
struct VisualObservationTests {
    private func frame(_ color: CGFloat) throws -> CGImage {
        let context = try #require(CGContext(data: nil, width: 512, height: 200, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(red: color, green: 0, blue: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 512, height: 200))
        return try #require(context.makeImage())
    }

    @Test func initialObservationIsImmediateAndSubsequentActionsAreBounded() async throws {
        let a = try frame(0), b = try frame(0.4), c = try frame(1)
        let first = try await VisualObservation.read(after: nil, verify: {}, sleep: { _ in
            Issue.record("initial screenshot should not sleep")
        }) { a }
        #expect(first.visual == nil)
        for (images, change, waits) in [
            ([b, b], VisualChange.settled, [35, 55]),
            ([a, b, b], .settled, [35, 100, 55]),
            ([a, a, a], .unchanged, [35, 100, 175]),
            ([a, a, c], .changing, [35, 100, 175]),
            ([b, c, b], .changing, [35, 55, 55]),
        ] {
            var checks = 0, reads = 0
            var delays = [Int]()
            let last = try await VisualObservation.read(after: first.fingerprint, verify: { checks += 1 },
                                                         sleep: { delays.append($0) }) {
                defer { reads += 1 }
                return try #require(images.indices.contains(reads) ? images[reads] : nil)
            }
            #expect(last.image === images.last)
            #expect(last.visual == change)
            #expect(delays == waits && reads == images.count && checks == reads * 2)
        }
    }

    @Test func onlyTransientCaptureFailuresAreRetriedAndOnlyOnce() async throws {
        let image = try frame(0)
        var attempts = 0
        let result = try await VisualObservation.read(after: nil, verify: {}, sleep: { _ in }) {
            attempts += 1
            if attempts == 1 { throw Failure.capture }
            return image
        }
        #expect(attempts == 2 && result.image === image)
        for error in [Failure.capture, .lost, .screen, .input, .geometry, .occluded] {
            var calls = 0
            await #expect(throws: error) {
                _ = try await VisualObservation.read(after: nil, verify: {}, sleep: { _ in }) {
                    calls += 1
                    throw error
                }
            }
            #expect(calls == (error == .capture ? 2 : 1))
        }
    }

    @Test func cancellationAndMovedWindowPreventAnotherSample() async throws {
        let image = try frame(0)
        let first = try await VisualObservation.read(after: nil, verify: {}) { image }
        var reads = 0
        await #expect(throws: Failure.moved) {
            var checks = 0
            _ = try await VisualObservation.read(after: first.fingerprint, verify: {
                checks += 1
                if checks == 3 { throw Failure.moved }
            }, sleep: { _ in }) { reads += 1; return image }
        }
        #expect(reads == 1)
        let task = Task {
            try await VisualObservation.read(after: first.fingerprint, verify: {}, sleep: { _ in
                withUnsafeCurrentTask { $0?.cancel() }
            }) { reads += 1; return image }
        }
        await #expect(throws: CancellationError.self) { _ = try await task.value }
        #expect(reads == 1)
    }
}

extension VisualObservationTests {
    @Test func clickDoesNotSettleOnEarlyUnrelatedChangesBeforeDelayedNavigation() async throws {
        let prior = try frame(0), counter = try frame(0.1), newTab = try frame(1)
        let first = try await VisualObservation.read(after: nil, verify: {}) { prior }
        var elapsed = 0, samples = 0
        let result = try await VisualObservation.read(after: first.fingerprint, click: true, verify: {},
                                                       sleep: { elapsed += $0 }) {
            samples += 1
            return elapsed < 320 ? counter : newTab
        }
        #expect(result.image === newTab && result.visual == .settled)
        #expect(samples <= 3 && elapsed <= 550)
    }
}

extension VisualObservationTests {
    @Test func onlyTheSecondClickCheckMayDiscountWindowChromeAwayFromTheHit() throws {
        let geometry = try Geometry(CGRect(x: -70, y: 120, width: 256, height: 100))
        let pixels = [UInt32](repeating: 0, count: 256 * 100)
        let original = VisualObservation.Fingerprint(width: 256, height: 100, pixels: pixels)
        func changed(_ row: Int) -> VisualObservation.Fingerprint {
            var copy = pixels
            for i in (row * 256)..<((row + 2) * 256) { copy[i] = 1 }
            return .init(width: 256, height: 100, pixels: copy)
        }
        let title = changed(10), content = changed(32)
        let click = Input(action: "click", x: 30, y: 195)
        let nearTitle = Input(action: "click", x: 30, y: 150)
        #expect(!original.matchesApproval(title, action: click, geometry: geometry))
        #expect(original.matchesApproval(title, action: click, geometry: geometry, afterActivation: true))
        #expect(!original.matchesApproval(title, action: nearTitle, geometry: geometry, afterActivation: true))
        #expect(!original.matchesApproval(content, action: click, geometry: geometry, afterActivation: true))
        #expect(!original.matchesApproval(title, action: Input(action: "key", key: "Enter"),
                                          geometry: geometry, afterActivation: true))
    }

    @Test func approvalChecksTheClickAreaAndRejectsPageChanges() async throws {
        let geometry = try Geometry(CGRect(x: -70, y: 120, width: 256, height: 100))
        let click = Input(action: "click", x: 30, y: 140)
        func sample(_ patch: CGRect) async throws -> VisualObservation.Fingerprint {
            let context = try #require(CGContext(data: nil, width: 512, height: 200, bitsPerComponent: 8,
                bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
            context.fill(patch)
            let image = try #require(context.makeImage())
            return try await VisualObservation.read(after: nil, verify: {}) { image }.fingerprint
        }
        let original = try await sample(.zero)
        let progress = try await sample(CGRect(x: 196, y: 36, width: 8, height: 8))
        let changedButton = try await sample(CGRect(x: 196, y: 156, width: 8, height: 8))
        let changedPage = try await sample(CGRect(x: 0, y: 0, width: 512, height: 80))
        #expect(original.matchesApproval(progress, action: click, geometry: geometry))
        #expect(!original.matchesApproval(changedButton, action: click, geometry: geometry))
        #expect(!original.matchesApproval(changedPage, action: click, geometry: geometry))
        for action in [Input(action: "key", key: "Enter"), Input(action: "type", text: "k"),
                       Input(action: "drag"), Input(action: "scroll")] {
            #expect(original.matchesApproval(original, action: action, geometry: geometry))
            #expect(!original.matchesApproval(progress, action: action, geometry: geometry))
        }
    }
}
