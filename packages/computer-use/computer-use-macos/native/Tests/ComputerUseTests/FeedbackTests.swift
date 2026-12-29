import AppKit
import Testing
@testable import ActSpaceComputerUse

@MainActor
struct FeedbackTests {
    @Test func dockProbesPassOnlyThroughOurOwnAnswerThenTheCursor() {
        let target = WindowIdentity(id: 101, pid: 23)
        let area = CGRect(x: 4, y: 8, width: 600, height: 300)
        func visible(_ hits: [CGWindowID: CGWindowID]) -> Bool {
            target.visibleThroughDock(frame: area, panel: 45, card: 62) { _, below in hits[below] }
        }
        #expect(visible([0: 62, 62: 45, 45: 101]))
        #expect(visible([0: 62, 62: 101]))
        #expect(!visible([0: 62, 62: 88, 88: 101]))
        #expect(!visible([0: 77, 77: 101]))
        #expect(!visible([0: 62, 62: 62]))
    }

    @Test func smallCoverBesideAnnotationsDoesNotSplitTheirVisibleBounds() throws {
        let target = WindowIdentity(id: 1, pid: 2)
        let rect = CGRect(x: 50, y: 40, width: 890, height: 527)
        let cover = Window(id: 3, pid: 4, layer: 102, rect: CGRect(x: 159, y: 460, width: 124, height: 124), alpha: 1)
        let marks = CGRect(x: 330, y: 338, width: 255, height: 140)
        let area = target.feedbackArea(windows: [cover, Window(id: 1, pid: 2, layer: 0, rect: rect, alpha: 1)],
            geometry: try Geometry(rect), panel: nil, screens: [rect], preferred: marks,
            isDockSurface: { _, _ in false }, isBadge: { _, _ in false })
        #expect(area?.contains(marks) == true)
        #expect(area?.intersection(cover.rect).isEmpty == true)
    }

    @Test func pointerBesideQuestionLeavesRoomForBothArrowAndTip() throws {
        let rect = CGRect(x: 0, y: 0, width: 890, height: 527)
        let target = WindowIdentity(id: 1, pid: 2)
        let cover = Window(id: 3, pid: 4, layer: 102, rect: CGRect(x: 641, y: 269, width: 126, height: 126), alpha: 1)
        let marks = CGRect(x: 385, y: 330, width: 117, height: 96)
        let region = target.feedbackArea(windows: [cover, Window(id: 1, pid: 2, layer: 0, rect: rect, alpha: 1)],
            geometry: try Geometry(rect), panel: nil, screens: [rect], preferred: marks,
            isDockSurface: { _, _ in false }, isBadge: { _, _ in false })
        #expect(region?.contains(marks) == true)
        #expect(region?.contains(CGPoint(x: 445, y: 407)) == true)
    }

    @Test func messagesRejectMixedAndMisleadingPayloads() throws {
        let hint = OverlayFeedback.Mark(kind: "hint", x: 1, y: 2, x2: 30, y2: 60, label: "在哪里？")
        try OverlayFeedback(action: "answer", text: "结果\n1. 已确认", marks: [hint]).validate()
        for invalid in [OverlayFeedback(action: "say", text: "a\nb"),
                        .init(action: "say", text: "点击 https://example.com"),
                        .init(action: "say", text: "等待", x: 4),
                        .init(action: "draw", marks: [hint]),
                        .init(action: "answer", text: "结果", marks: [hint, hint]),
                        .init(action: "click", x: 1, y: 1)] {
            #expect(throws: Failure.invalid) { try invalid.validate() }
        }
    }

    @Test func strokesAreClippedToTheVisibleArea() throws {
        let area = CGRect(x: 60, y: 90, width: 420, height: 250)
        let ink = AnnotationLayer(area: area, scale: 2)
        let from = CGPoint(x: 160, y: 130), to = CGPoint(x: 240, y: 210)
        for kind in ["circle", "box", "arrow"] {
            try ink.add(.init(kind: kind, x: 0, y: 0, number: 2), start: from, end: to)
        }
        #expect(ink.root.masksToBounds)
        #expect(ink.root.frame == area)
        #expect(ink.root.bounds == area)
        #expect(ink.obstacles.count == 6)
        #expect(ink.obstacles.allSatisfy { area.contains($0) })
        #expect(throws: Failure.occluded) {
            try ink.add(.init(kind: "box", x: 0, y: 0), start: from, end: .zero)
        }
    }

    @Test func speechFitsNearEveryCornerAndDeclinesAnUnusableSliver() throws {
        let area = CGRect(x: 24, y: 32, width: 350, height: 224)
        for x in [area.minX + 1, area.maxX - 1] {
            for y in [area.minY + 1, area.maxY - 1] {
                let bubble = try SpeechBubble(text: "我找到了，可以先看看清理明细。", tip: CGPoint(x: x, y: y), area: area)
                #expect(area.contains(bubble.frame))
            }
        }
        #expect(throws: Failure.occluded) {
            _ = try SpeechBubble(text: "Hello", tip: .zero, area: CGRect(x: 0, y: 0, width: 90, height: 45))
        }
    }
}
