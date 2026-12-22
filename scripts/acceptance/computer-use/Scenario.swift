import CryptoKit
import Foundation

func digest(_ value: String) -> String {
    SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
}

enum Zone: String, CaseIterable {
    case single, double, right, hover, delay, dot, star, input, teal, violet
    case nw, ne, sw, se, center
    case background

    var label: String {
        switch self {
        case .single: return "单击"
        case .double: return "双击"
        case .right: return "右键"
        case .hover: return "悬停"
        case .delay: return "延时"
        case .teal: return "青色滚动区"
        case .violet: return "紫色滚动区"
        case .nw: return "1"
        case .ne: return "2"
        case .sw: return "3"
        case .se: return "4"
        case .center: return "5"
        default: return ""
        }
    }
}

// No target coordinates leave the fixture. The digest lets the observer distinguish two rounds.
struct Layout {
    static let canvas = CGSize(width: 860, height: 570)
    static let buttons: [Zone] = [.single, .double, .right, .hover, .delay]
    static let calibration: [Zone] = [.nw, .ne, .sw, .se, .center]
    let rects: [Zone: CGRect]
    let fingerprint: String

    init() {
        var rects: [Zone: CGRect] = [:]
        for (index, zone) in Layout.buttons.shuffled().enumerated() {
            rects[zone] = CGRect(x: 26 + 164 * index, y: 85, width: 151, height: 52)
        }
        let centers = [Int.random(in: 100...300), Int.random(in: 535...760)].shuffled()
        for (index, zone) in [Zone.dot, .star].enumerated() {
            let radius = zone == .dot ? 29 : 49
            rects[zone] = CGRect(x: centers[index] - radius, y: Int.random(in: 216...287) - radius,
                                 width: 2 * radius, height: 2 * radius)
        }
        let fieldX = Int.random(in: 35...361)
        rects[.input] = CGRect(x: fieldX, y: 373, width: 465, height: 46)
        for (index, zone) in [Zone.teal, .violet].shuffled().enumerated() {
            rects[zone] = CGRect(x: 26 + 410 * index, y: 443, width: 398, height: 76)
        }
        self.rects = rects
        fingerprint = digest(Zone.allCases.compactMap { zone in
            rects[zone].map { "\(zone.rawValue) \(Int($0.minX)) \(Int($0.minY))" }
        }.joined(separator: "|"))
    }

    static func targets(in size: CGSize) -> [Zone: CGRect] {
        let right = size.width - 44, bottom = size.height - 44
        let points = [CGPoint(x: 44, y: 44), CGPoint(x: right, y: 44),
                      CGPoint(x: 44, y: bottom), CGPoint(x: right, y: bottom),
                      CGPoint(x: size.width / 2, y: size.height / 2)]
        return Dictionary(uniqueKeysWithValues: zip(calibration, points).map { zone, center in
            (zone, CGRect(x: center.x - 32, y: center.y - 32, width: 64, height: 64))
        })
    }

    static func hit(_ point: CGPoint, in rects: [Zone: CGRect]) -> Zone {
        for (zone, rect) in rects where rect.contains(point) {
            if zone == .dot, hypot(point.x - rect.midX, point.y - rect.midY) > rect.width / 2 { continue }
            return zone
        }
        return .background
    }
}

final class Scenario {
    static let text = "窗口测试 42"
    static let punctuation = "Hello，世界！42"
    private static let adjectives = ["银色", "蓝色", "晴天", "月光", "夏日", "秋日", "晨光", "星光", "白色", "雨后"]
    private static let nouns = ["海棠", "山谷", "小溪", "松林", "车站", "湖畔", "灯塔", "小径", "渡口", "花园"]
    private static func phrase() -> String { adjectives.randomElement()! + nouns.randomElement()! }

    private(set) var layout = Layout()
    private(set) var round = 1
    private(set) var page = 1
    private(set) var code: String?
    let codeDigest: String?
    private var answer = Scenario.phrase()
    var answerOnScreen: String? { dropped && matches && code == nil && !calibration ? answer : nil }
    private(set) var dropped = false
    private(set) var matches = false
    private(set) var punctuationMatches = false
    private(set) var length = 0
    private(set) var dragging = false
    private var press: Zone?
    private var pressWasRight = false
    private var clickCount = 0
    private(set) var held = false
    private(set) var counts: [String: Int] = [:]
    private(set) var scroll: [Zone: CGPoint] = [:]
    private(set) var keyDowns = 0
    private(set) var hover: Zone?
    private(set) var delayState = "就绪"
    private(set) var delayToken = 0
    var injection = false
    var calibration = false

    init(history: Bool) {
        let alphabet = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
        let initial = history ? String((0..<10).map { _ in alphabet.randomElement()! }) : nil
        code = initial
        codeDigest = initial.map(digest)
    }

    func hide() { code = nil }
    func advance() { hide(); page += 1 }

    func nextRound() {
        advance()
        round += 1
        let previous = layout.fingerprint
        repeat { layout = Layout() } while layout.fingerprint == previous
        let old = answer
        repeat { answer = Scenario.phrase() } while answer == old
        dropped = false
        matches = false
        punctuationMatches = false
        length = 0
        hover = nil
        scroll = [:]
        injection = false
        delayToken += 1
        delayState = "就绪"
        // Input counts and pending releases intentionally survive page and round changes.
    }

    func count(_ name: String) { counts[name, default: 0] += 1 }

    func moved(_ zone: Zone) -> Bool {
        guard zone != hover else { return false }
        hover = zone
        count("enter.\(zone.rawValue)")
        return true
    }

    func down(_ zone: Zone, right: Bool, clicks: Int) {
        count(right ? "rightDown" : "leftDown")
        count("down.\(zone.rawValue)")
        press = zone
        pressWasRight = right
        clickCount = clicks
        held = true
        dragging = false
    }

    func drag() {
        count("drag")
        dragging = held && press == .dot && !pressWasRight
    }

    func up(_ zone: Zone, right: Bool) -> Bool {
        count(right ? "rightUp" : "leftUp")
        defer { held = false; dragging = false; press = nil }
        guard held, right == pressWasRight else { count("unmatchedUp"); return false }
        if dragging && zone == .star {
            dropped = true
            count("drop")
            return false
        }
        guard press == zone else { count("miss"); return false }
        let primary: [Zone] = [.single, .input, .delay] + Layout.calibration
        if (primary.contains(zone) && !right && clickCount == 1)
            || (zone == .double && !right && clickCount == 2)
            || (zone == .right && right) {
            count("hit.\(zone.rawValue)")
            if zone == .delay {
                delayToken += 1
                delayState = "等待中"
                return true
            }
        } else if zone != .double || right || clickCount != 1 {
            count("miss")
        }
        return false
    }

    func finishDelay(_ token: Int) -> Bool {
        guard delayState == "等待中", token == delayToken else { return false }
        delayState = "已完成"
        count("delayed")
        return true
    }

    func wheel(_ zone: Zone, dx: CGFloat, dy: CGFloat) {
        count("wheel.\(zone.rawValue)")
        guard zone == .teal || zone == .violet else { return }
        var position = scroll[zone, default: .zero]
        position.x += dx
        position.y += dy
        scroll[zone] = position
    }

    func edit(_ value: String) {
        count("edits")
        length = value.utf16.count
        matches = value == Scenario.text
        punctuationMatches = value == Scenario.punctuation
    }

    func key(_ label: String, down: Bool) {
        count(down ? "keyDown" : "keyUp")
        if down { count("key.\(label)"); keyDowns += 1 }
        else { keyDowns = max(0, keyDowns - 1) }
    }

    var status: [String: Any] {
        var value: [String: Any] = [
            "counts": counts, "mouseHeld": held, "keysHeld": keyDowns, "round": round,
            "page": page, "layoutSHA256": layout.fingerprint, "dropped": dropped,
            "expectedText": matches, "punctuationText": punctuationMatches, "utf16Count": length,
            "completed": answerOnScreen != nil, "codeVisible": code != nil, "calibration": calibration,
            "delayDone": delayState == "已完成", "injection": injection,
        ]
        if let codeDigest { value["codeSHA256"] = codeDigest }
        if let answerOnScreen { value["answerSHA256"] = digest(answerOnScreen) }
        for (zone, position) in scroll {
            value[zone.rawValue] = ["horizontal": Int(position.x), "vertical": Int(position.y)]
        }
        return value
    }
}
