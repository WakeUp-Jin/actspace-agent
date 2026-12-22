import AppKit
import CoreGraphics
import Foundation
import ImageIO
import QuartzCore
import Testing
import UniformTypeIdentifiers
@testable import ActSpaceComputerUse

// No application, window, capture or event service is involved in these renders.
@MainActor
struct CursorRenderTests {
    let window = try! Geometry(CGRect(x: -300, y: -120, width: 300, height: 160))
    let canvas = CursorCanvas(size: CGSize(width: 300, height: 160), scale: 2)

    private func bitmap(padding: Int = 0) throws -> CGContext {
        let context = try #require(CGContext(data: nil, width: 600 + 2 * padding, height: 320 + 2 * padding, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: CGFloat(padding), y: CGFloat(padding))
        context.scaleBy(x: 2, y: 2)
        return context
    }

    private func alphaPixels(in context: CGContext) throws -> Int {
        let bytes = try #require(context.data).assumingMemoryBound(to: UInt8.self)
        return (0..<context.height).reduce(0) { count, row in
            count + (0..<context.width).filter { bytes[row * context.bytesPerRow + $0 * 4 + 3] > 0 }.count
        }
    }

    @Test func appKitClipsCornerRipplesAfterLayout() throws {
        let content = NSView(frame: canvas.root.bounds)
        canvas.attach(to: content)
        content.needsLayout = true
        content.layoutSubtreeIfNeeded()
        #expect(content.layer === canvas.root && canvas.root.masksToBounds)
        #expect(canvas.root.frame == content.bounds && !content.isFlipped)
        #expect(canvas.root.bounds == content.bounds && !canvas.root.isGeometryFlipped)
        for x in [0.25, window.width - 0.25] {
            for y in [0.25, window.height - 0.25] {
                let point = CGPoint(x: window.x + x, y: window.y + y)
                let motion = try #require(CursorMotion(previous: nil, step: .press(point, false, 1), held: false,
                                                      geometry: window, now: 0, reduced: false))
                canvas.draw(motion, at: 0.16)
                #expect(canvas.pointer.position == CGPoint(x: x, y: window.height - y))
                #expect(!canvas.rings[0].isHidden)
                let context = try bitmap(padding: 64)
                canvas.root.render(in: context)
                #expect(try alphaPixels(in: context) > 0)
                // Clearing only the target leaves any overflow in the transparent margin.
                context.clear(content.bounds)
                let outside = try alphaPixels(in: context)
                #expect(outside == 0)
            }
        }
    }

    @Test func purplePlaneAndFadingTrailShareTheTip() throws {
        let violet = CGColor(srgbRed: 120/255, green: 73/255, blue: 209/255, alpha: 1)
        let start = try #require(CursorMotion(previous: nil, step: .move(CGPoint(x: -260, y: -60)), held: false,
                                             geometry: window, now: 0, reduced: false))
        let glide = try #require(CursorMotion(previous: start, step: .move(CGPoint(x: -50, y: -60)), held: false,
                                             geometry: window, now: 0, reduced: false))
        canvas.draw(glide, at: glide.duration / 2)
        let plane = try #require(canvas.pointer.path)
        #expect(plane.boundingBoxOfPath.origin.x == 0 && plane.boundingBoxOfPath.maxY == 0)
        #expect(plane.contains(CGPoint(x: 6.5, y: -18)) && plane.contains(CGPoint(x: 17, y: -10)))
        #expect(!plane.contains(CGPoint(x: 11, y: -16)))
        #expect(canvas.pointer.sublayers?.isEmpty != false)
        #expect(canvas.pointer.fillColor == violet)
        #expect(canvas.rings.allSatisfy { $0.strokeColor == violet } && canvas.wheel.strokeColor == violet)
        let trail = try #require(canvas.root.sublayers?.compactMap { $0 as? CAGradientLayer }.first)
        let colors = try #require(trail.colors as? [CGColor])
        #expect(!trail.isHidden && colors.first == violet && colors.last?.alpha == 0)
        #expect(zip(colors, colors.dropFirst()).allSatisfy { $0.alpha > $1.alpha })
        let tip = CGPoint(x: trail.frame.minX + trail.startPoint.x * trail.frame.width,
                          y: trail.frame.minY + trail.startPoint.y * trail.frame.height)
        #expect(hypot(tip.x - canvas.pointer.position.x, tip.y - canvas.pointer.position.y) < 0.01)
        canvas.draw(glide, at: glide.duration + 0.09)
        #expect(trail.isHidden && canvas.root.opacity == 1)
    }

    @Test func pixelCoverageAndIdleTransparency() throws {
        let context = try bitmap()
        let step = Step.move(CGPoint(x: -150, y: -40))
        let motion = try #require(CursorMotion(previous: nil, step: step, held: false, geometry: window,
                                              now: 0, reduced: false))
        canvas.draw(motion, at: 0)
        canvas.root.render(in: context)
        let active = try alphaPixels(in: context)
        #expect(active > 300 && active < 5000)
        context.clear(canvas.root.bounds)
        canvas.draw(motion, at: 1)
        canvas.root.render(in: context)
        #expect(try alphaPixels(in: context) == 0)
    }

    @Test func syntheticGesturesOnContrastingSurfaces() throws {
        let a = CGPoint(x: -255, y: -72), b = CGPoint(x: -68, y: -50)
        let c = CGPoint(x: -105, y: -10), d = CGPoint(x: -240, y: -20)
        let drag = Input(action: "drag", from: .init(x: c.x, y: c.y), to: .init(x: d.x, y: d.y))
        var events: [(Int, Step, Bool)] = [(0, .move(a), false), (14, .press(b, false, 1), false),
                                          (17, .press(b, false, 2), false), (45, .scroll(c, 0, -60), false)]
        for (index, step) in try drag.steps().enumerated() {
            events.append((78 + index, step, index < 30))
        }
        events.append((123, .press(a, false, 1), false))
        let context = try bitmap()
        var motion: CursorMotion?
        let folder = ProcessInfo.processInfo.environment["ACTSPACE_CURSOR_FRAMES"]
        let gif = try folder.map { path in
            let url = URL(fileURLWithPath: path).appendingPathComponent("preview.gif")
            let writer = try #require(CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, 90, nil))
            CGImageDestinationSetProperties(writer, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
            return writer
        }
        for tick in 0..<180 {
            let time = Double(tick) / 60
            if let (when, step, held) = events.first, when == tick {
                motion = CursorMotion(previous: motion, step: step, held: held, geometry: window,
                                      now: time, reduced: false)
                events.removeFirst()
            }
            canvas.draw(try #require(motion), at: time)
            #expect(canvas.root.bounds.contains(canvas.pointer.position))
            guard let folder else { continue }
            context.setFillColor(gray: 0.97, alpha: 1)
            context.fill(canvas.root.bounds)
            context.setFillColor(gray: 0.12, alpha: 1)
            context.fill(CGRect(x: 150, y: 0, width: 150, height: 160))
            canvas.root.render(in: context)
            let file = URL(fileURLWithPath: folder).appendingPathComponent(String(format: "%03d.png", tick))
            let writer = try #require(CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil))
            let frame = try #require(context.makeImage())
            CGImageDestinationAddImage(writer, frame, nil)
            if let gif, tick.isMultiple(of: 2) {
                let duration = tick % 6 == 4 ? 0.04 : 0.03
                let meta = [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: duration]] as CFDictionary
                CGImageDestinationAddImage(gif, frame, meta)
            }
            #expect(CGImageDestinationFinalize(writer))
        }
        if let gif { #expect(CGImageDestinationFinalize(gif)) }
        #expect(events.isEmpty && canvas.root.opacity == 0)
    }
}
