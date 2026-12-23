import { describe, expect, it } from "vitest";
import {
  MIN_TURN_PITCH_PX, MOUNT_STEP, MOUNTED_TURNS, collapseMountedTurns, expandMountedTurns, fillMountedTurns, openingTurns, openMountedTurns,
  revealMountedTurn, tailStart, turnIndexOf,
} from "../components/conversation/mounted-turns";

const turnsOf = (count: number, prefix = "t") => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}` }));
const hint = () => ({ current: 0 });

describe("openMountedTurns", () => {
  it("mounts everything while the session is no longer than the tail", () => {
    expect(openMountedTurns("s", [])).toEqual({ sessionId: "s", firstId: null, openId: null });
    expect(openMountedTurns("s", turnsOf(1))).toEqual({ sessionId: "s", firstId: null, openId: "t0" });
    expect(openMountedTurns("s", turnsOf(MOUNTED_TURNS))).toEqual({ sessionId: "s", firstId: null, openId: "t0" });
  });

  it("mounts only the tail of a longer session", () => {
    expect(tailStart(MOUNTED_TURNS + 1)).toBe(1);
    expect(openMountedTurns("s", turnsOf(MOUNTED_TURNS + 1))).toEqual({ sessionId: "s", firstId: "t1", openId: "t1" });
    expect(openMountedTurns("s", turnsOf(200))).toEqual({ sessionId: "s", firstId: "t180", openId: "t180" });
  });

  it("mounts fewer turns at first when asked to", () => {
    expect(openMountedTurns("s", turnsOf(200), 6)).toEqual({ sessionId: "s", firstId: "t194", openId: "t194" });
    // 会话比要挂的还短：全部挂上。
    expect(openMountedTurns("s", turnsOf(4), 6)).toEqual({ sessionId: "s", firstId: null, openId: "t0" });
  });
});

describe("openingTurns", () => {
  it("mounts what fits the viewport when every turn is as short as a turn gets, plus one", () => {
    expect(openingTurns(MIN_TURN_PITCH_PX * 4)).toBe(5);
    expect(openingTurns(MIN_TURN_PITCH_PX * 4 + 1)).toBe(6);
    expect(openingTurns(706)).toBe(6);
    expect(openingTurns(1)).toBe(2);
  });

  it("never mounts more than the tail", () => {
    expect(openingTurns(MIN_TURN_PITCH_PX * MOUNTED_TURNS)).toBe(MOUNTED_TURNS);
    expect(openingTurns(100_000)).toBe(MOUNTED_TURNS);
  });

  it("mounts the whole tail while the viewport has not been measured", () => {
    expect(openingTurns(0)).toBe(MOUNTED_TURNS);
    expect(openingTurns(Number.NaN)).toBe(MOUNTED_TURNS);
  });

  it("leaves room to scroll: even the shortest turns overflow the viewport by more than the scroll-to-bottom distance", () => {
    // 挂上的内容要比视口高出 80px 以上（use-conversation-scroll.ts 的自动往上补），否则第一帧之后还得再补一次。
    const gap = 28;
    for (let height = 200; height <= 3000; height += 37) {
      const turns = openingTurns(height);
      if (turns < MOUNTED_TURNS) expect(turns * MIN_TURN_PITCH_PX - gap).toBeGreaterThan(height + 80);
    }
  });
});

describe("fillMountedTurns", () => {
  it("mounts a step more of the tail each time until the tail is whole", () => {
    const turns = turnsOf(200);
    const opened = openMountedTurns("s", turns, 6);
    const once = fillMountedTurns(opened, turns, 194);
    // 打开时挂载的第一轮不变：补上的轮排在它前面，和挂回来的历史一样不播入场动画。
    expect(once).toEqual({ sessionId: "s", firstId: `t${194 - MOUNT_STEP}`, openId: "t194" });
    const twice = fillMountedTurns(once, turns, 194 - MOUNT_STEP);
    const thrice = fillMountedTurns(twice, turns, 194 - MOUNT_STEP * 2);
    expect(thrice).toEqual({ sessionId: "s", firstId: "t180", openId: "t194" });
    expect(fillMountedTurns(thrice, turns, 180)).toBe(thrice);
  });

  it("stops at the first loaded turn of a session shorter than the tail", () => {
    const turns = turnsOf(9);
    const opened = openMountedTurns("s", turns, 6);
    expect(opened.firstId).toBe("t3");
    expect(fillMountedTurns(opened, turns, 3)).toEqual({ sessionId: "s", firstId: null, openId: "t3" });
  });

  it("returns the same state when the tail is whole or more than the tail is mounted", () => {
    const turns = turnsOf(60);
    const opened = openMountedTurns("s", turns);
    expect(fillMountedTurns(opened, turns, 40)).toBe(opened);
    const expanded = expandMountedTurns(opened, turns, 40);
    expect(fillMountedTurns(expanded, turns, 35)).toBe(expanded);
  });
});

describe("turnIndexOf", () => {
  it("treats null as the first loaded turn, so a page the Host prepends later is mounted too", () => {
    expect(turnIndexOf(turnsOf(5), null, hint())).toBe(0);
    expect(turnIndexOf([...turnsOf(20, "earlier"), ...turnsOf(5)], null, hint())).toBe(0);
  });

  it("follows the turn after earlier turns are prepended or later ones removed", () => {
    const at = hint();
    const turns = turnsOf(50);
    expect(turnIndexOf(turns, "t30", at)).toBe(30);
    expect(turnIndexOf([...turnsOf(20, "earlier"), ...turns], "t30", at)).toBe(50);
    expect(turnIndexOf(turns.slice(0, 40), "t30", at)).toBe(30);
    expect(turnIndexOf(turns.slice(0, 10), "t30", at)).toBe(-1);
  });

  it("does not search again while the turn stays where it was", () => {
    const at = hint();
    const turns = turnsOf(200);
    expect(turnIndexOf(turns, "t180", at)).toBe(180);
    let reads = 0;
    const counted = turns.map((turn) => ({ get id() { reads += 1; return turn.id; } }));
    // 追加新的一轮不改变它的位置：只读记着的那一项。
    expect(turnIndexOf([...counted, { id: "t200" }], "t180", at)).toBe(180);
    expect(reads).toBe(1);
  });
});

describe("expandMountedTurns", () => {
  it("mounts one more step above, and everything once the first loaded turn is within a step", () => {
    const from = MOUNT_STEP + 2;
    const turns = turnsOf(MOUNTED_TURNS + from);
    const opened = openMountedTurns("s", turns);
    const once = expandMountedTurns(opened, turns, from);
    expect(once).toEqual({ sessionId: "s", firstId: "t2", openId: `t${from}` });
    const twice = expandMountedTurns(once, turns, 2);
    expect(twice).toEqual({ sessionId: "s", firstId: null, openId: `t${from}` });
  });

  it("returns the same state when nothing is left to mount", () => {
    const turns = turnsOf(5);
    const opened = openMountedTurns("s", turns);
    expect(expandMountedTurns(opened, turns, 0)).toBe(opened);
  });
});

describe("collapseMountedTurns", () => {
  it("goes back to the tail and forgets which turns were brought back", () => {
    const turns = turnsOf(60);
    const expanded = { sessionId: "s", firstId: null, openId: "t30" };
    expect(collapseMountedTurns(expanded, turns, 0)).toEqual({ sessionId: "s", firstId: "t40", openId: "t40" });
  });

  it("follows the tail as turns are appended", () => {
    const opened = openMountedTurns("s", turnsOf(30));
    expect(collapseMountedTurns(opened, turnsOf(31), 10)).toEqual({ sessionId: "s", firstId: "t11", openId: "t11" });
  });

  it("never mounts more: the same state comes back when the tail would start earlier", () => {
    const turns = turnsOf(60);
    const opened = openMountedTurns("s", turns);
    expect(collapseMountedTurns(opened, turns, 40)).toBe(opened);
    // 回退删掉了后面的轮：末尾一段的起点比现在靠前，不往回挂。
    expect(collapseMountedTurns(opened, turns.slice(0, 45), 40)).toBe(opened);
  });
});

describe("revealMountedTurn", () => {
  it("mounts from the requested turn on", () => {
    const turns = turnsOf(60);
    const opened = openMountedTurns("s", turns);
    expect(revealMountedTurn(opened, turns, 40, 7)).toEqual({ sessionId: "s", firstId: "t7", openId: "t40" });
    expect(revealMountedTurn(opened, turns, 40, 0)).toEqual({ sessionId: "s", firstId: null, openId: "t40" });
  });

  it("returns the same state for a mounted or unknown turn", () => {
    const turns = turnsOf(60);
    const opened = openMountedTurns("s", turns);
    expect(revealMountedTurn(opened, turns, 40, 40)).toBe(opened);
    expect(revealMountedTurn(opened, turns, 40, 59)).toBe(opened);
    expect(revealMountedTurn(opened, turns, 40, -1)).toBe(opened);
  });
});
