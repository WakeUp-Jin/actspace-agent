import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import Testing
@testable import ActSpaceComputerUse

struct CaptureTests {
    @Test func retinaAndLargeBudgetMapping() throws {
        let geometry = try Geometry(CGRect(x: -300, y: 22, width: 2701, height: 1600))
        let standard = try ImageSize(geometry: geometry, scale: 1)
        #expect(standard.width == 2701 && standard.height == 1600)
        let retina = try ImageSize(geometry: geometry, scale: 2)
        #expect(retina.edge == 4096)
        #expect(abs(Double(retina.height) - 4096 * 1600 / 2701.0) <= 0.5)
        for scale: Double in [.nan, .infinity, 5, 0, -1] {
            #expect(throws: Failure.geometry) { try ImageSize(geometry: geometry, scale: scale) }
        }
    }

    @Test func actualPNGBudgetAndRejectCroppedImage() async throws {
        let geometry = try Geometry(CGRect(x: 100, y: 0, width: 240, height: 120))
        let size = try ImageSize(geometry: geometry, scale: 2)
        let context = try #require(CGContext(data: nil, width: size.width, height: size.height,
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(red: 0.9, green: 0, blue: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: size.width, height: size.height))
        let image = try #require(context.makeImage())
        let full = try await Capture.encode(image, original: size, geometry: geometry)
        let budget = full.png.count - 1
        let smaller = try await Capture.encode(image, original: size, geometry: geometry, budget: budget)
        #expect(smaller.png.count <= budget && smaller.size.edge < size.edge)
        let source = try #require(CGImageSourceCreateWithData(smaller.png as CFData, nil))
        let decoded = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(decoded.width == smaller.size.width && decoded.height == smaller.size.height)
        let cropped = try #require(image.cropping(to: CGRect(x: 1, y: 0, width: size.width - 1, height: size.height)))
        await #expect(throws: Failure.geometry) { try await Capture.encode(cropped, original: size, geometry: geometry) }
    }

    @Test func permissionRefusalAndRevocation() {
        for code in [-3801, -3803, -3817, -3821] {
            #expect(Capture.screenError(NSError(domain: SCStreamErrorDomain, code: code)) == .screen)
        }
        #expect(Capture.screenError(NSError(domain: SCStreamErrorDomain, code: -3815)) == .lost)
        #expect(Capture.screenError(NSError(domain: "other", code: -3801)) == .capture)
    }
}
