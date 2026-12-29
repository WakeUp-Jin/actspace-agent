import { describe, expect, it } from "vitest";
import {
  COMPUTER_USE_KEYS, COMPUTER_USE_LIMITS, computerUseScreenPoint, isComputerUseAction, validateComputerUseMapping,
} from "../src/index.js";

const mapping = { width: 640, height: 400, wholeWindow: true as const, geometry: { x: -150, y: 19, width: 320, height: 200 } };

describe("image coordinates", () => {
  it.each([0.5, 1, 2])("maps centers and all corners once at %sx", scale => {
    const width = 320 * scale;
    const height = 200 * scale;
    for (const x of [0, width / 2, width - 1]) for (const y of [0, height / 2, height - 1]) {
      expect(computerUseScreenPoint({ ...mapping, width, height }, { x, y })).toEqual({
        x: -150 + (x + 0.5) / scale, y: 19 + (y + 0.5) / scale,
      });
    }
  });
  it("rejects crops, abnormal scale, nonfinite values, overflow and invalid edges", () => {
    for (const patch of [{ wholeWindow: false }, { width: 500 }, { width: 0 }, { height: Number.NaN },
      { width: 1, height: 200 }, { width: 3200, height: 2000 }, { geometry: { ...mapping.geometry, y: Infinity } }]) {
      expect(() => validateComputerUseMapping({ ...mapping, ...patch } as typeof mapping)).toThrow("invalid_geometry");
    }
    for (const x of [-1, 0.5, 640, NaN, Infinity]) expect(() => computerUseScreenPoint(mapping, { x, y: 30 })).toThrow("out_of_bounds");
  });
});

it("accepts only one bounded action, with frame identity on every input including keys", () => {
  const frameId = "F_1";
  for (const input of [
    { action: "click", x: 0, y: 12, count: 2 }, { action: "click", x: 0, y: 12, button: "right" },
    { action: "move", x: 0, y: 0 }, { action: "drag", from: { x: 0, y: 0 }, to: { x: 1, y: 1 } },
    { action: "scroll", x: 0, y: 0, deltaX: 0, deltaY: -250 }, { action: "type", text: "中文 test，。" },
    ...COMPUTER_USE_KEYS.map(key => ({ action: "key", key })),
  ]) {
    expect(isComputerUseAction({ ...input, frameId })).toBe(true);
    expect(isComputerUseAction(input)).toBe(false);
    expect(isComputerUseAction({ ...input, frameId, windowId: "B" })).toBe(false);
  }
  for (const input of [
    null, [], [{ action: "screenshot" }], { action: "screenshot", target: "other" },
    { action: "key", frameId, key: "Command+Tab" }, { action: "type", frameId, text: "x\ny" },
    { action: "type", frameId, text: "x".repeat(COMPUTER_USE_LIMITS.textLength + 1) },
    { action: "wait", ms: 0 }, { action: "wait", ms: COMPUTER_USE_LIMITS.waitMs + 1 },
    { action: "list_frames", limit: 51 }, { action: "recall_frame", frameId: "../other" },
    { action: "scroll", frameId, x: 0, y: 0, deltaX: 0, deltaY: Infinity },
    { action: "click", frameId, x: 0, y: 0, count: 2, button: "right" },
  ]) expect(isComputerUseAction(input)).toBe(false);
  expect(isComputerUseAction({ action: "list_frames", limit: 50, cursor: "page" })).toBe(true);
  expect(isComputerUseAction({ action: "recall_frame", frameId })).toBe(true);
});

it("only allows a bounded app proposal and purpose together on screenshot", () => {
  const proposal = { action: "screenshot", application: "备忘录", purpose: "整理待办" };
  expect(isComputerUseAction(proposal)).toBe(true);
  expect(isComputerUseAction({ ...proposal, application: "com.apple.Notes" })).toBe(true);
  for (const patch of [
    { application: undefined }, { purpose: undefined }, { application: " " }, { purpose: "a\nb" },
    { application: "x".repeat(129) }, { purpose: "x".repeat(257) }, { application: "a\u202eb" },
    { mode: "foreground" }, { windowId: 1 }, { approved: true }, { action: "click", x: 1, y: 1, frameId: "f" },
  ]) expect(isComputerUseAction({ ...proposal, ...patch })).toBe(false);
});

it("allows only a boolean presentation hint on a named screenshot, never a fallback grant", () => {
  const request = { action: "screenshot", application: "QQ", purpose: "显示窗口" };
  for (const bringToFront of [false, true]) expect(isComputerUseAction({ ...request, bringToFront })).toBe(true);
  for (const bringToFront of ["true", 1, null]) expect(isComputerUseAction({ ...request, bringToFront })).toBe(false);
  expect(isComputerUseAction({ ...request, sessionFeedback: true })).toBe(false);
  expect(isComputerUseAction({ action: "screenshot", bringToFront: true })).toBe(false);
  expect(isComputerUseAction({ action: "click", frameId: "a", x: 2, y: 1, bringToFront: true })).toBe(false);
});
