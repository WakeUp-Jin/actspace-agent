import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct ImageSize: Equatable {
    let width, height: Int
    var edge: Int { max(width, height) }

    init(geometry: Geometry, scale: Double, edgeLimit: Int = 4096) throws {
        guard scale.isFinite, scale > 0, scale <= 4, edgeLimit > 0 else { throw Failure.geometry }
        let ratio = min(scale, Double(edgeLimit) / max(geometry.width, geometry.height))
        width = Int((geometry.width * ratio).rounded())
        height = Int((geometry.height * ratio).rounded())
        guard width > 0, height > 0 else { throw Failure.geometry }
    }
}

struct Capture {
    let size: ImageSize
    let png: Data
    var fingerprint: VisualObservation.Fingerprint?
    var visual: VisualChange?
    var occluded = false
    var overlayHidden = false

    static func screenError(_ error: Error) -> Failure {
        let ns = error as NSError
        guard ns.domain == SCStreamErrorDomain else { return .capture }
        switch ns.code {
        case -3801, -3803, -3817, -3821: return .screen
        case -3813, -3815: return .lost
        default: return .capture
        }
    }

    @MainActor
    static func take(filter: SCContentFilter, geometry: Geometry,
                     after baseline: VisualObservation.Fingerprint? = nil, click: Bool = false,
                     verify: () throws -> Void = {}) async throws -> Capture {
        let sample = try await sampleFrame(filter: filter, geometry: geometry, after: baseline, click: click, verify: verify)
        let size = try ImageSize(geometry: geometry, scale: Double(filter.pointPixelScale))
        var result = try await encode(sample.image, original: size, geometry: geometry)
        result.fingerprint = sample.fingerprint
        result.visual = sample.visual
        return result
    }

    @MainActor
    static func sampleFrame(filter: SCContentFilter, geometry: Geometry,
                            after baseline: VisualObservation.Fingerprint? = nil, click: Bool = false,
                            verify: () throws -> Void) async throws -> VisualObservation {
        let size = try ImageSize(geometry: geometry, scale: Double(filter.pointPixelScale))
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.ignoreGlobalClipSingleWindow = true
        config.includeChildWindows = false
        config.scalesToFit = true
        config.preservesAspectRatio = true
        return try await VisualObservation.read(after: baseline, click: click, verify: verify) {
            do {
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard image.width == size.width, image.height == size.height else { throw Failure.geometry }
                return image
            } catch let error as Failure {
                throw error
            } catch {
                throw screenError(error)
            }
        }
    }

    // Encode off the main actor. Retry using the very same capture, never a different frame or crop.
    static func encode(_ image: CGImage, original: ImageSize, geometry: Geometry,
                       budget: Int = 5 * 1024 * 1024) async throws -> Capture {
        guard image.width == original.width, image.height == original.height else { throw Failure.geometry }
        var size = original
        for _ in 0..<6 {
            try Task.checkCancellation()
            let bitmap: CGImage
            if size == original {
                bitmap = image
            } else {
                guard let context = CGContext(data: nil, width: size.width, height: size.height,
                    bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.capture }
                context.interpolationQuality = .high
                context.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
                guard let resized = context.makeImage() else { throw Failure.capture }
                bitmap = resized
            }
            let data = NSMutableData()
            guard let encoder = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
            else { throw Failure.capture }
            CGImageDestinationAddImage(encoder, bitmap, nil)
            guard CGImageDestinationFinalize(encoder) else { throw Failure.capture }
            if data.length <= budget { return Capture(size: size, png: data as Data) }
            let factor = min(0.85, 0.95 * sqrt(Double(budget) / Double(data.length)))
            let limit = Int(Double(size.edge) * factor)
            guard limit > 0 else { throw Failure.limit }
            size = try ImageSize(geometry: geometry, scale: 4, edgeLimit: limit)
        }
        throw Failure.limit
    }
}

extension LiveWindow {
    // One authorized window only. Bound the retries to two short delays for
    // WindowServer ordering. No input, activation or re-selection in this path.
    func observeFrame(filter: SCContentFilter, geometry: Geometry,
                      after baseline: VisualObservation.Fingerprint? = nil, click: Bool = false,
                      caption: String? = nil) async throws -> Capture {
        if let overlay = cursor() {
            for delay in sessionFeedback && caption == nil ? [0] : [0, 80, 160] {
                if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
                try Task.checkCancellation()
                _ = try checkForObservation(geometry)
                do {
                    try overlay.observe(caption: nil)
                    _ = try check(geometry)
                    break
                } catch Failure.occluded where mode == .background {
                    overlay.hide()
                    overlay.controls?.detach()
                }
            }
        }
        // Capture *after* any ordering delay. A frame taken before the window
        // reappears must never become actionable just because time elapsed.
        var image = try await Capture.take(filter: filter, geometry: geometry, after: baseline, click: click) {
            _ = try checkForObservation(geometry)
        }
        try Task.checkCancellation()
        do {
            _ = try check(geometry)
            if let caption { try cursor()?.observe(caption: caption) }
        } catch Failure.occluded where mode == .background {
            cursor()?.controls?.detach()
            if sessionFeedback {
                // A cover arriving after the previous frame can prevent this caption.
                // Reject just the visual request. A plain observation remains usable.
                guard caption == nil else { throw Failure.occluded }
                image.overlayHidden = true
            } else {
                backgroundFocus.reset()
                image.occluded = true
            }
        }
        return image
    }
}
