import AppKit
import QuartzCore

extension CursorCanvas {
    func attach(to content: NSView) {
        // AppKit sets the hosted layer's masksToBounds from the view when attaching it.
        content.clipsToBounds = true
        content.layer = root
        content.wantsLayer = true
        let fullScreen = content.window.map { window in window.screen?.frame == window.frame } ?? false
        installOutline(squareCorners: fullScreen)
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
    private var visibleArea: CGRect?
    private var displayBounds: CGRect?
    private var badge: ControlBadge?
    private var presentationGeneration: UInt = 0
    private var speech: SpeechBubble?
    private var speechExpiry: Task<Void, Never>?
    private var ink: AnnotationLayer?
    var hasAnnotations: Bool { !(ink?.obstacles.isEmpty ?? true) }
    private(set) var answer: AnswerPanel?
    weak var controls: ControlBar?
    var controlID: CGWindowID? { controls?.visibleID }

    func reorder() {
        guard let backgroundWindow, let panel, panel.isVisible else { return }
        panel.order(.above, relativeTo: Int(backgroundWindow.id))
        answer?.order(.above, relativeTo: panel.windowNumber)
        CATransaction.flush()
    }

    func alignControls() {
        guard let windowID, let panel, let area = visibleArea else { return }
        controls?.place(above: area.offsetBy(dx: panel.frame.minX, dy: panel.frame.minY), relativeTo: windowID)
    }

    func indicate(_ point: CGPoint, dashed: Bool) {
        guard let canvas else { return }
        let ring = CAShapeLayer()
        ring.name = "indication"
        let center = CGPoint(x: point.x - geometry.x, y: geometry.rect.maxY - point.y)
        ring.path = CGPath(ellipseIn: CGRect(x: center.x - 18, y: center.y - 18, width: 36, height: 36), transform: nil)
        ring.strokeColor = NSColor.systemPurple.cgColor
        ring.fillColor = NSColor.systemPurple.withAlphaComponent(0.1).cgColor
        ring.lineWidth = 2
        if dashed { ring.lineDashPattern = [5, 3] }
        canvas.root.addSublayer(ring)
    }

    func clearIndication() {
        canvas?.root.sublayers?.filter { $0.name == "indication" }.forEach { $0.removeFromSuperlayer() }
    }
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
    @discardableResult
    func review(_ windows: [Window], displays: [CGRect]? = nil) -> Bool {
        guard let target = backgroundWindow else { return true }
        lastReview = CACurrentMediaTime()
        let id = windowID
        let height = CGDisplayBounds(CGMainDisplayID()).height
        let screens = displays ?? NSScreen.screens.map {
            CGRect(x: $0.frame.minX, y: height - $0.frame.maxY, width: $0.frame.width, height: $0.frame.height)
        }
        let cardID = answer.flatMap { CGWindowID(exactly: $0.windowNumber) }
        let barID = controlID
        let list = windows.filter { $0.pid != getpid() || ($0.id != barID && $0.id != cardID) }
        guard let area = target.feedbackArea(
            windows: list, geometry: geometry, panel: id, screens: screens, preferred: displayBounds,
            isDockSurface: { visibleThroughDock($0, area: $1, target: target, panel: id, card: cardID) },
            isBadge: { focus?.isSharingBadge($0, of: $1) == true }) else {
            hide()
            return false
        }
        let oldArea = visibleArea
        visibleArea = CGRect(x: area.minX - geometry.x, y: geometry.rect.maxY - area.maxY,
                             width: area.width, height: area.height)
        if let visibleArea { badge?.place(in: visibleArea) }
        if oldArea != visibleArea {
            if let area = visibleArea, let panel {
                let onScreen = area.offsetBy(dx: panel.frame.minX, dy: panel.frame.minY)
                // A transient pointer over a button must not destroy the
                // card before mouse-up. WindowServer clips it under higher
                // windows. Withdraw it if the card leaves the exposed area.
                if answer.map({ !onScreen.intersects($0.frame) }) == true ||
                    speech.map({ !area.contains($0.frame) }) == true ||
                    ink?.obstacles.contains(where: { !area.contains($0) }) == true {
                    clearPresentation()
                }
            }
            alignControls()
        }
        return true
    }

    // macOS can report a full-display Dock layer with alpha 1 even on an idle
    // desktop. Verify its process and bounds before doing a fixed number of probes.
    private func visibleThroughDock(_ surface: Window, area: CGRect, target: WindowIdentity, panel: CGWindowID?, card: CGWindowID?) -> Bool {
        guard let dock = NSRunningApplication(processIdentifier: surface.pid), !dock.isTerminated,
              dock.bundleIdentifier == "com.apple.dock",
              dock.executableURL?.path == "/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock"
        else { return false }
        let height = CGDisplayBounds(CGMainDisplayID()).height
        let screen = CGRect(x: surface.rect.minX, y: height - surface.rect.maxY,
                            width: surface.rect.width, height: surface.rect.height)
        guard NSScreen.screens.contains(where: { $0.frame == screen }) else { return false }
        return target.visibleThroughDock(frame: CGRect(x: area.minX, y: height - area.maxY, width: area.width, height: area.height),
                                         panel: panel, card: card) { point, below in
            CGWindowID(exactly: NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: Int(below)))
        }
    }

    private func refreshVisibility() -> Bool {
        guard backgroundWindow != nil else { return true }
        return review((try? Window.visible()) ?? [])
    }

    func observe(caption: String?) throws {
        if panel == nil {
            guard refreshVisibility() else { throw Failure.occluded }
            let area = visibleArea ?? CGRect(origin: .zero, size: geometry.rect.size)
            // Start at the visible edge, not at the hardware pointer or the first click.
            let start = CGPoint(x: geometry.x + area.midX, y: geometry.rect.maxY - area.maxY + min(48, area.height / 2))
            motion = CursorMotion(previous: nil, step: .move(start), held: false, geometry: geometry,
                                  now: CACurrentMediaTime(), reduced: true)
            present()
        }
        guard windowID != nil else { throw Failure.occluded }
        alignControls()
        if let caption {
            // Legacy captions remain available even in a narrow sliver.
            do { try speak(caption) } catch { badge?.show(caption) }
        }
    }

    func approach(_ point: CGPoint) async throws {
        guard windowID != nil else { throw Failure.occluded }
        posted(.move(point), held: false)
        guard let motion else { throw Failure.occluded }
        if motion.duration > 0 {
            try await Task.sleep(for: .seconds(motion.duration))
        }
        try Task.checkCancellation()
        guard windowID != nil else { throw Failure.occluded }
        canvas?.draw(motion, at: motion.start + motion.duration, persistent: true)
        CATransaction.flush()
    }

    func keyboardFeedback(_ typing: Bool) {
        badge?.show(typing ? "正在输入" : "正在按键", seconds: 1.2)
    }

    func posted(_ step: Step, held: Bool) {
        guard backgroundWindow == nil || visibleArea != nil else { return }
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
            let indicator = ControlBadge(frame: .zero)
            indicator.compactBar = controls != nil
            indicator.place(in: visibleArea ?? content.bounds)
            content.addSubview(indicator)
            badge = indicator
            panel = window
            canvas = surface
        }
        guard let panel, panel.frame == frame, let canvas else { hide(); return }
        let opening = !panel.isVisible
        if !opening {
            canvas.draw(motion, at: CACurrentMediaTime(), persistent: true)
        } else if let target = backgroundWindow {
            // WindowServer may not list the panel until the layer transaction is
            // committed. Order it blank, then verify its position before drawing.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            canvas.root.opacity = 0
            CATransaction.commit()
            panel.order(.above, relativeTo: Int(target.id))
            CATransaction.flush()
            guard windowID != nil, refreshVisibility() else { hide(); return }
            canvas.draw(motion, at: CACurrentMediaTime(), persistent: true)
        } else {
            canvas.draw(motion, at: CACurrentMediaTime(), persistent: true)
            panel.orderFrontRegardless()
            guard windowID != nil else { hide(); return }
        }
        if opening {
            canvas.fadeOutline(entering: true, reduced: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        }
        link = panel.displayLink(target: self, selector: #selector(draw(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func draw(_ sender: CADisplayLink) {
        // Between actions check only while animating, independently of refresh rate.
        if backgroundWindow != nil, CACurrentMediaTime() - lastReview >= 0.05, !refreshVisibility() { return }
        guard let motion, motion.opacity(at: sender.targetTimestamp) > 0 else {
            // Keep the settled tip and badge without running a display link during idle time.
            link?.invalidate()
            link = nil
            return
        }
        canvas?.draw(motion, at: sender.targetTimestamp, persistent: true)
    }

    // Only a normal end of control can linger. A pause, lost target, or
    // visibility failure always takes the immediate hide path.
    func finish(_ completion: @escaping @MainActor () -> Void) {
        guard backgroundWindow != nil, windowID != nil, let canvas,
              !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, refreshVisibility()
        else { hide(); completion(); return }
        clearPresentation()
        motion = nil
        link?.invalidate()
        link = nil
        badge?.isHidden = true
        canvas.fadeOutline(entering: false, reduced: false)
        CATransaction.flush()
        DispatchQueue.main.asyncAfter(deadline: .now() + CursorCanvas.fadeOutDuration) {
            self.hide()
            completion()
        }
    }

    func hide() {
        clearPresentation()
        visibleArea = nil
        badge?.show(nil)
        badge = nil
        motion = nil
        link?.invalidate()
        link = nil
        panel?.close()
        panel = nil
        canvas = nil
    }
}

extension CursorOverlay {
    func clearPresentation() {
        presentationGeneration &+= 1
        speechExpiry?.cancel()
        speechExpiry = nil
        displayBounds = nil
        speech?.removeFromSuperview()
        speech = nil
        ink?.root.removeFromSuperlayer()
        ink = nil
        answer?.close()
        answer = nil
    }

    private func speak(_ text: String) throws {
        guard let content = panel?.contentView, let tip = motion?.target else { throw Failure.occluded }
        let bubble = try SpeechBubble(text: text, tip: tip, area: visibleArea ?? content.bounds)
        speechExpiry?.cancel()
        speech?.removeFromSuperview()
        speech = bubble
        content.addSubview(bubble)
        revealFeedback(bubble)
        speechExpiry = Task { [weak self, weak bubble] in
            try? await Task.sleep(for: .milliseconds(min(6500, 3000 + 50 * text.count)))
            guard !Task.isCancelled, let bubble else { return }
            if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                bubble.animator().alphaValue = 0
                try? await Task.sleep(for: .milliseconds(240))
            }
            bubble.removeFromSuperview()
            if self?.speech === bubble { self?.speech = nil }
        }
    }

    func display(_ feedback: OverlayFeedback) async throws {
        try feedback.validate()
        // Keep the arrow and tip in a single visible region while showing
        // speech over ink. An unrelated floating window can split the area.
        var requested = feedback.marks == nil && ink != nil ? displayBounds ?? CGRect.null : CGRect.null
        for mark in feedback.marks ?? [] {
            for p in [CGPoint(x: mark.x, y: mark.y), CGPoint(x: mark.x2 ?? mark.x, y: mark.y2 ?? mark.y)] {
                guard geometry.contains(p) else { throw Failure.bounds }
                requested = requested.union(CGRect(origin: p, size: CGSize(width: 0.01, height: 0.01)))
            }
        }
        if let x = feedback.x, let y = feedback.y {
            requested = requested.union(CGRect(x: x, y: y, width: 0.01, height: 0.01))
        }
        let previousBounds = displayBounds
        var committed = false
        defer { if !committed, windowID != nil { displayBounds = previousBounds } }
        if !requested.isNull { displayBounds = requested }
        guard refreshVisibility(), let panel, let content = panel.contentView, let canvas, windowID != nil
        else { throw Failure.occluded }
        let area = visibleArea ?? content.bounds
        func local(_ x: CGFloat, _ y: CGFloat) throws -> CGPoint {
            guard geometry.contains(CGPoint(x: x, y: y)) else { throw Failure.bounds }
            let point = CGPoint(x: x - geometry.x, y: geometry.rect.maxY - y)
            guard area.contains(point) else { throw Failure.occluded }
            return point
        }
        if feedback.action == "say", let text = feedback.text {
            let generation = presentationGeneration
            if let x = feedback.x, let y = feedback.y {
                _ = try local(x, y)
                try await approach(CGPoint(x: x, y: y))
            }
            guard refreshVisibility(), windowID != nil, generation == presentationGeneration else { throw Failure.occluded }
            try speak(text)
            committed = true
            return
        }
        let marks = feedback.marks ?? []
        let drawing = AnnotationLayer(area: area, scale: panel.backingScaleFactor)
        for mark in marks {
            try drawing.add(mark, start: local(mark.x, mark.y), end: local(mark.x2 ?? mark.x, mark.y2 ?? mark.y))
        }
        let oldInk = feedback.marks == nil ? ink : nil
        var card: AnswerPanel?
        if feedback.action == "answer", let text = feedback.text {
            let hint = marks.first { $0.kind == "hint" }
            let origin = panel.frame.origin
            let obstacles = (oldInk ?? drawing).obstacles.map { $0.offsetBy(dx: origin.x, dy: origin.y) }
            let surface = try AnswerPanel(text: text, question: hint?.label,
                area: area.offsetBy(dx: origin.x, dy: origin.y), obstacles: obstacles)
            surface.dismiss = { [weak self] in self?.clearPresentation() }
            if let hint {
                surface.showHint = { [weak self] in
                    Task { @MainActor [weak self, weak surface] in
                        // The click may put a pointer overlay on the card. Recheck
                        // the destination in display(), not the old card bounds.
                        guard let self, let surface, self.answer === surface else { return }
                        try? await self.pointOut(hint)
                    }
                }
            }
            card = surface
        }
        clearPresentation()
        displayBounds = requested.isNull ? nil : requested
        if !marks.isEmpty || oldInk != nil {
            ink = oldInk ?? drawing
            canvas.root.addSublayer((oldInk ?? drawing).root)
        }
        if let card {
            answer = card
            card.order(.above, relativeTo: panel.windowNumber)
            if let view = card.contentView { revealFeedback(view) }
        }
        CATransaction.flush()
        committed = true
    }

    private func pointOut(_ hint: OverlayFeedback.Mark) async throws {
        guard let x2 = hint.x2, let y2 = hint.y2 else { throw Failure.invalid }
        let x = min(hint.x, x2), y = min(hint.y, y2)
        let center = (hint.x + x2) / 2
        let box = OverlayFeedback.Mark(kind: "box", x: x, y: y, x2: max(hint.x, x2), y2: max(hint.y, y2))
        let area = visibleArea ?? CGRect(origin: .zero, size: geometry.rect.size)
        let top = geometry.rect.maxY - area.maxY
        var marks = [box]
        if y - top > 36 {
            marks.append(.init(kind: "arrow", x: max(geometry.x + area.minX + 5, center - 60),
                               y: max(top + 5, y - 58), x2: center, y2: y - 4))
        }
        try await display(OverlayFeedback(action: "draw", marks: marks))
        try await display(OverlayFeedback(action: "say", text: "看这里", x: center, y: (hint.y + y2) / 2))
    }
}
