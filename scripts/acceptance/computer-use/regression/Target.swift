import AppKit

// The live driver can only operate its own child. It cannot be pointed at another app.
@MainActor
final class TestEditor: NSTextView {
    private var clicks = 0, keys = 0, page = 1
    private var hit = false
    private var probeClicks = 0, probeKeys = 0
    private var probing = false
    private func reportProbe() {
        try? "clicks=\(probeClicks) keys=\(probeKeys)".write(toFile: "covered.state", atomically: true, encoding: .utf8)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        let p = event.locationInWindow
        probing = abs(p.x - 110) < 2 && abs(p.y - 85) < 2
        if probing {
            probeClicks += 1
            window?.makeFirstResponder(self)
            reportProbe()
            return
        }
        clicks += 1
        hit = abs(p.x - 380) < 2 && abs(p.y - 85) < 2
        window?.makeFirstResponder(self)
        backgroundColor = .lightGray
        report()
        guard hit else { return }
        // A transient hover/press update precedes the real view transition, as in Mole.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.28) { [self] in
            page = 2
            backgroundColor = .white
            report()
        }
    }

    override func keyDown(with event: NSEvent) {
        if probing {
            if event.characters == "Z" { probeKeys += 1 } else { probeKeys = -1 }
            reportProbe()
            return
        }
        keys += 1
        super.keyDown(with: event)
        report()
    }

    func report() {
        // No user input or system content in the evidence.
        let state = "clicks=\(clicks) hit=\(hit) page=\(page) keys=\(keys) exact=\(string == "K9中")"
        try? state.write(toFile: "target.state", atomically: true, encoding: .utf8)
    }

    static func run(secondary: Bool = false) {
        let app = NSApplication.shared
        app.setActivationPolicy(secondary ? .regular : .accessory)
        let view = TestEditor(frame: CGRect(x: 0, y: 0, width: secondary ? 360 : 480, height: 240))
        view.isRichText = false
        view.font = .systemFont(ofSize: 28)
        view.textColor = .black
        view.backgroundColor = .systemTeal
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = view
        // The second isolated process also stands in for a freshly opened permission page.
        window.title = secondary ? "录屏与系统录音" : "ActSpace · 隔离测试"
        if secondary { view.string = "ActSpace · 隔离测试（模拟授权）" }
        window.setFrameTopLeftPoint(NSPoint(x: 64, y: NSScreen.screens[0].visibleFrame.maxY - 60))
        window.orderFrontRegardless()
        if !secondary { view.report() }
        print(window.windowNumber)
        fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { exit(1) }
        app.run()
    }
}
