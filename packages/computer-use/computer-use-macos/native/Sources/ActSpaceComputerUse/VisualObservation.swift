import CoreGraphics
import Foundation

enum VisualChange: String, Encodable {
    case unchanged, settled, changing
}

// Compare only small, local samples. A change (including a blinking caret) is
// never proof of success. Only the final full-window image will be encoded.
struct VisualObservation {
    // At most 256 × 160 RGBA pixels per sample, kept only in the helper.
    // Normal observation still compares the complete sample exactly.
    struct Fingerprint: Equatable {
        let width, height: Int
        let pixels: [UInt32]

        func matchesApproval(_ current: Self, action: Input, geometry: Geometry, afterActivation: Bool = false) -> Bool {
            guard width == current.width, height == current.height else { return false }
            if self == current { return true }
            // Only a click has a single, known destination. Allow a small
            // animation elsewhere, never a change around that destination.
            guard action.action == "click", let x = action.x, let y = action.y,
                  geometry.contains(CGPoint(x: x, y: y)) else { return false }
            let sx = CGFloat(width) / geometry.width, sy = CGFloat(height) / geometry.height
            let column = (x - geometry.x) * sx, row = (y - geometry.y) * sy
            let radiusX = max(2, 32 * sx), radiusY = max(2, 24 * sy)
            var remaining = pixels.count / 100
            for i in pixels.indices where pixels[i] != current.pixels[i] {
                let sampleRow = CGFloat(i / width)
                if abs(CGFloat(i % width) - column) <= radiusX &&
                    abs(sampleRow - row) <= radiusY { return false }
                // Only the second check, immediately after switching focus,
                // may discount inactive/active title-bar drawing. Never
                // exclude a sample from the protected click area above.
                if afterActivation && sampleRow + 1 <= 32 * sy { continue }
                guard remaining > 0 else { return false }
                remaining -= 1
            }
            return true
        }
    }

    let image: CGImage
    let fingerprint: Fingerprint
    let visual: VisualChange?

    private static func fingerprint(_ image: CGImage) async throws -> Fingerprint {
        let width = min(256, image.width), height = min(160, image.height)
        let stride = width * 4
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: stride, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.capture }
        context.interpolationQuality = .medium
        context.setBlendMode(.copy)
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let pixels = context.data else { throw Failure.capture }
        return withExtendedLifetime(context) {
            let words = UnsafeBufferPointer(start: pixels.assumingMemoryBound(to: UInt32.self), count: width * height)
            return Fingerprint(width: width, height: height, pixels: Array(words))
        }
    }

    @MainActor
    static func read(after baseline: Fingerprint?, click: Bool = false, verify: () throws -> Void,
                     sleep: (Int) async throws -> Void = { try await Task.sleep(for: .milliseconds($0)) },
                     capture: () async throws -> CGImage) async throws -> Self {
        var last: Fingerprint?
        var retried = false
        var delay = baseline == nil ? 0 : (click ? 100 : 35)
        for attempt in 0..<3 {
            if delay > 0 { try await sleep(delay) }
            try Task.checkCancellation()
            try verify()
            let image: CGImage
            do {
                image = try await capture()
            } catch Failure.capture where !retried {
                // Only retry a transient screenshot failure. Never replay an input,
                // retry an authorization error, or fall back to another window.
                retried = true
                try await sleep(90)
                try Task.checkCancellation()
                try verify()
                image = try await capture()
            }
            try Task.checkCancellation()
            try verify()
            let current = try await fingerprint(image)
            try Task.checkCancellation()
            guard let baseline else { return Self(image: image, fingerprint: current, visual: nil) }
            if current == last && current != baseline {
                return Self(image: image, fingerprint: current, visual: .settled)
            }
            if attempt == 2 {
                let unchanged = current == baseline && current == last
                return Self(image: image, fingerprint: current, visual: unchanged ? .unchanged : .changing)
            }
            // A click can update hover/counters immediately, then switch tabs only
            // after double-click disambiguation. Do not settle on those early frames.
            if click && attempt == 0 { delay = 260 }
            else { delay = current == baseline ? (attempt == 0 ? 100 : 175) : 55 }
            last = current
        }
        throw Failure.capture
    }
}
