import AppKit
import QuartzCore

extension CursorCanvas {
    func attach(to content: NSView) {
        // AppKit sets the hosted layer's masksToBounds from the view when attaching it.
        content.clipsToBounds = true
        content.layer = root
        content.wantsLayer = true
    }
}

@MainActor
private final class CursorPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(frame: CGRect, background: Bool) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        ignoresMouseEvents = true
        hidesOnDeactivate = false
        hasShadow = false
        isReleasedWhenClosed = false
        isExcludedFromWindowsMenu = true
        animationBehavior = .none
        collectionBehavior = background ? [.transient, .ignoresCycle] :
            [.transient, .ignoresCycle, .fullScreenAuxiliary, .moveToActiveSpace]
        level = background ? .normal : .floating
        sharingType = .none
        setFrame(frame, display: false)
    }
}

@MainActor
final class CursorOverlay {
    typealias Schedule = (@escaping @MainActor @Sendable () -> Void) -> Void

    private let geometry: Geometry
    private let backgroundWindow: WindowIdentity?
    private let focus: WindowFocus?
    private var uncovered = false
    private var lastReview: TimeInterval = 0
    private var panel: CursorPanel?
    private var canvas: CursorCanvas?
    private var link: CADisplayLink?
    private(set) var motion: CursorMotion?
    private var pending = false
    private let schedule: Schedule

    init?(geometry: Geometry, enabled: Bool?, backgroundWindow: WindowIdentity? = nil,
          focus: WindowFocus? = nil,
          schedule: @escaping Schedule = { DispatchQueue.main.async(execute: $0) }) {
        guard enabled ?? true else { return nil }
        self.geometry = geometry
        self.backgroundWindow = backgroundWindow
        self.focus = focus
        self.schedule = schedule
    }

    var windowID: CGWindowID? {
        guard let panel, panel.isVisible, panel.windowNumber > 0 else { return nil }
        return CGWindowID(exactly: panel.windowNumber)
    }

    // Reuse the safety check before each input step, including an in-flight
    // drag. A covering window can move without any app activation notification.
    func review(_ windows: [Window]) {
        guard let target = backgroundWindow else { return }
        lastReview = CACurrentMediaTime()
        let id = windowID
        uncovered = target.canShowFeedback(
            windows: windows, geometry: geometry, panel: id,
            isDockSurface: { visibleThroughDock($0, target: target, panel: id) },
            isBadge: { focus?.isSharingBadge($0, of: $1) == true })
        if !uncovered, motion != nil || panel != nil { hide() }
    }

    // macOS can report a full-display Dock layer with alpha 1 even on an idle
    // desktop. Verify its process and bounds before doing a fixed number of probes.
    private func visibleThroughDock(_ surface: Window, target: WindowIdentity, panel: CGWindowID?) -> Bool {
        guard let dock = NSRunningApplication(processIdentifier: surface.pid), !dock.isTerminated,
              dock.bundleIdentifier == "com.apple.dock",
              dock.executableURL?.path == "/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock"
        else { return false }
        let height = CGDisplayBounds(CGMainDisplayID()).height
        let screen = CGRect(x: surface.rect.minX, y: height - surface.rect.maxY,
                            width: surface.rect.width, height: surface.rect.height)
        guard NSScreen.screens.contains(where: { $0.frame == screen }) else { return false }
        return target.visibleThroughDock(frame: geometry.panelFrame(mainHeight: height), panel: panel) { point, below in
            CGWindowID(exactly: NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: Int(below)))
        }
    }

    private func refreshVisibility() -> Bool {
        guard backgroundWindow != nil else { return true }
        review((try? Window.visible()) ?? [])
        return uncovered
    }

    // Never wait for a frame during delivery. Coalesce updates, including the wheel's preceding move.
    func posted(_ step: Step, held: Bool) {
        guard backgroundWindow == nil || uncovered else { return }
        guard let next = CursorMotion(previous: motion, step: step, held: held, geometry: geometry,
                                      now: CACurrentMediaTime(),
                                      reduced: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion) else { return }
        motion = next
        guard link == nil, !pending else { return }
        pending = true
        schedule { [weak self] in self?.present() }
    }

    private func present() {
        pending = false
        guard let motion, motion.opacity(at: CACurrentMediaTime()) > 0 else { return }
        guard refreshVisibility() else { return }
        let frame = geometry.panelFrame(mainHeight: CGDisplayBounds(CGMainDisplayID()).height)
        if panel == nil {
            let window = CursorPanel(frame: frame, background: backgroundWindow != nil)
            guard let content = window.contentView, window.frame == frame else { window.close(); return }
            let surface = CursorCanvas(size: frame.size, scale: window.backingScaleFactor)
            surface.attach(to: content)
            panel = window
            canvas = surface
        }
        guard let panel, panel.frame == frame, let canvas else { hide(); return }
        if let target = backgroundWindow {
            // WindowServer may not list the panel until the layer transaction is
            // committed. Order it blank, then verify its position before drawing.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            canvas.root.opacity = 0
            CATransaction.commit()
            panel.order(.above, relativeTo: Int(target.id))
            CATransaction.flush()
            guard windowID != nil, refreshVisibility() else { hide(); return }
            canvas.draw(motion, at: CACurrentMediaTime())
        } else {
            canvas.draw(motion, at: CACurrentMediaTime())
            panel.orderFrontRegardless()
            guard windowID != nil else { hide(); return }
        }
        link = panel.displayLink(target: self, selector: #selector(draw(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func draw(_ sender: CADisplayLink) {
        // Between actions check only while animating, independently of refresh rate.
        if backgroundWindow != nil, CACurrentMediaTime() - lastReview >= 0.05, !refreshVisibility() { return }
        guard let motion, motion.opacity(at: sender.targetTimestamp) > 0 else {
            // Preserve the last tip for the next glide in the same authorization.
            link?.invalidate()
            link = nil
            panel?.orderOut(nil)
            return
        }
        canvas?.draw(motion, at: sender.targetTimestamp)
    }

    func hide() {
        uncovered = false
        motion = nil
        link?.invalidate()
        link = nil
        panel?.close()
        panel = nil
        canvas = nil
    }
}
