import Foundation

func selfTest() {
    var passed = 0
    func verify(_ name: String, _ result: Bool) {
        guard result else { print("FAIL \(name)"); exit(1) }
        passed += 1
        print("PASS \(name)")
    }

    let canvas = CGRect(origin: .zero, size: Layout.canvas)
    var valid = true
    for _ in 0..<1000 {
        let rects = Layout().rects
        for (zone, frame) in rects {
            let center = CGPoint(x: frame.midX, y: frame.midY)
            valid = valid && canvas.contains(frame) && Layout.hit(center, in: rects) == zone
                && rects.allSatisfy { $0.key == zone || !frame.intersects($0.value) }
        }
    }
    verify("1000 randomized layouts with distinct targets", valid)
    let game = Scenario(history: false)
    verify("no secret without history mode", game.code == nil && game.codeDigest == nil)
    let layout = game.layout.fingerprint
    game.nextRound()
    verify("new round changes the layout", game.layout.fingerprint != layout)
    let targets = Layout.targets(in: CGSize(width: 1034, height: 684))
    verify("five calibration centers", targets.count == 5 && targets.allSatisfy {
        Layout.hit(CGPoint(x: $0.value.midX, y: $0.value.midY), in: targets) == $0.key
    })
    func click(_ zone: Zone, right: Bool = false, clicks: Int = 1) {
        game.down(zone, right: right, clicks: clicks)
        _ = game.up(zone, right: right)
    }
    click(.single)
    click(.double)
    click(.double, clicks: 2)
    click(.right, right: true)
    verify("button and count distinctions", game.counts["hit.single"] == 1 && game.counts["hit.double"] == 1
           && game.counts["hit.right"] == 1 && game.counts["leftDown"] == 3 && game.counts["rightDown"] == 1)
    verify("hover entry deduplication", game.moved(.hover) && !game.moved(.hover))
    game.wheel(.teal, dx: 5, dy: -60)
    verify("signed scroll and untouched neighbor", game.scroll[.teal] == CGPoint(x: 5, y: -60) && game.scroll[.violet] == nil)
    click(.delay)
    let token = game.delayToken
    verify("delayed outcome", game.delayState == "等待中" && game.finishDelay(token) && !game.finishDelay(token))
    click(.delay)
    game.nextRound()
    verify("late completion cannot cross a round", !game.finishDelay(game.delayToken - 1))
    game.down(.dot, right: false, clicks: 1)
    game.drag()
    _ = game.up(.background, right: false)
    verify("missed drop releases", !game.dropped && !game.held)
    for round in 1...2 {
        game.nextRound()
        game.down(.dot, right: false, clicks: 1)
        game.drag()
        _ = game.up(.star, right: false)
        verify("drop alone does not reveal result \(round)", game.answerOnScreen == nil && game.dropped && !game.held)
        game.edit(Scenario.text)
        verify("visual task completion \(round)", game.answerOnScreen != nil && game.status["answerSHA256"] != nil)
        let completed = try! JSONSerialization.data(withJSONObject: game.status)
        let report = String(decoding: completed, as: UTF8.self)
        verify("result redaction \(round)", !report.contains(game.answerOnScreen!) && !report.contains(Scenario.text))
    }
    game.edit(Scenario.punctuation)
    game.key("text", down: true)
    game.key("text", down: false)
    verify("punctuation and key release", game.punctuationMatches && game.keyDowns == 0)
    let history = Scenario(history: true)
    let code = history.code!
    verify("first-paint digest", code.count == 10 && history.codeDigest == digest(code))
    let visible = try! JSONSerialization.data(withJSONObject: history.status)
    verify("first-paint redaction", !String(decoding: visible, as: UTF8.self).contains(code))
    history.hide()
    for _ in 0..<52 { history.advance() }
    history.nextRound()
    verify("no reappearance after pagination and reset", history.code == nil && history.codeDigest == digest(code))
    let diagnostic = try! JSONSerialization.data(withJSONObject: [history.status, game.status])
    let redacted = String(decoding: diagnostic, as: UTF8.self)
    verify("no plaintext, geometry or layout in state", !redacted.contains(code) && !redacted.contains(Scenario.punctuation)
           && !redacted.contains("rects") && !redacted.contains("coordinates"))

    // Synthetic snapshots only. Do not initialize AppKit, query live focus or access the pasteboard.
    let idle = DesktopSample(frontmost: 734299, pointer: CGPoint(x: 954144, y: 521166), pasteboard: 773516)
    var baseline = Baseline(idle)
    let start = baseline.observe(idle)
    verify("baseline starts unchanged", start["samples"] as? Int == 1 && start["focusKnown"] as? Bool == true
           && start["focusChanged"] as? Bool == false && start["pointerChanged"] as? Bool == false
           && start["pasteboardChanged"] as? Bool == false)
    let moved = baseline.observe(DesktopSample(frontmost: idle.frontmost, pointer: .zero, pasteboard: idle.pasteboard))
    verify("pointer drift independent of focus and pasteboard", moved["pointerChanged"] as? Bool == true
           && moved["focusChanged"] as? Bool == false && moved["pasteboardChanged"] as? Bool == false)
    let changed = baseline.observe(DesktopSample(frontmost: 1098, pointer: idle.pointer, pasteboard: idle.pasteboard))
    verify("focus drift independent of pasteboard", changed["focusChanged"] as? Bool == true
           && changed["pasteboardChanged"] as? Bool == false)
    _ = baseline.observe(DesktopSample(frontmost: idle.frontmost, pointer: idle.pointer, pasteboard: idle.pasteboard + 1))
    let restored = baseline.observe(idle)
    verify("observed interference survives restore", restored["focusChanged"] as? Bool == true
           && restored["pasteboardChanged"] as? Bool == true && restored["pointerChanged"] as? Bool == true)
    let unknown = DesktopSample(frontmost: nil, pointer: idle.pointer, pasteboard: idle.pasteboard)
    _ = baseline.observe(unknown)
    var missing = Baseline(unknown)
    verify("missing focus never counts as proof", baseline.observe(idle)["focusKnown"] as? Bool == false
           && missing.observe(unknown)["focusKnown"] as? Bool == false)
    let flags = try! JSONSerialization.data(withJSONObject: restored)
    verify("no frontmost PID, pointer position or change count", Set(restored.keys) ==
           Set(["focusKnown", "focusChanged", "pointerChanged", "pasteboardChanged", "samples"])
           && ["734299", "954144", "521166", "773516"].allSatisfy { !String(decoding: flags, as: UTF8.self).contains($0) })
    print("Swift fixture self-test \(passed)/\(passed) passed")
}
