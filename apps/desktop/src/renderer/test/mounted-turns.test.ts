import { describe, expect, it } from "vitest";
import {
  MOUNT_STEP, MOUNTED_TURNS, collapseMountedTurns, expandMountedTurns, openMountedTurns, revealMountedTurn, tailStart, turnIndexOf,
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
