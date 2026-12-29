import { expect, it, vi } from "vitest";
import { isComputerUseAction } from "@actspace/computer-use";
import { fixture, preview, text } from "./fixture.js";

it("loads the built-in workflow with the first live image, never with recalled frames, and reloads after compaction", async () => {
  const { controller, run, ctx, session } = await fixture();
  try {
    await controller.select("s");
    const first = await run({ action: "screenshot" });
    expect(text(first)).toContain("# Computer Use");
    expect(text(first).length).toBeLessThan(2048);
    const frameId = preview(first).frame!.frameId;
    expect(text(await run({ action: "recall_frame", frameId }))).not.toContain("# Computer Use");
    expect(text(await run({ action: "screenshot" }))).not.toContain("# Computer Use");
    const latest = vi.spyOn(session.journal, "latestEvent");
    latest.mockReturnValueOnce({ seq: 500 } as NonNullable<ReturnType<typeof session.journal.latestEvent>>);
    expect(text(await run({ action: "screenshot" }))).toContain("# Computer Use");
    latest.mockRestore();
  } finally { await controller.dispose(); await ctx.fiber.dispose(); }
});

it("shows speech, marks, answer and local follow-up without a new artifact, capture or input", async () => {
  const { controller, provider, run, ctx, files } = await fixture();
  try {
    await controller.select("s");
    const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
    const mark = { kind: "circle", x: 10, y: 20, x2: 100, y2: 80, number: 1 };
    const hint = { kind: "hint", x: 15, y: 40, x2: 98, y2: 58, label: "在哪儿看明细？" };
    for (const args of [
      { action: "say", frameId, x: 10, y: 20, text: "检查明细" },
      { action: "draw", frameId, marks: [mark] },
      { action: "answer", frameId, marks: [mark, hint], text: "已检查\n1. 查看明细" },
      { action: "draw", frameId, marks: [] },
    ]) {
      const result = await run(args);
      expect(result.status).toBe("completed");
      expect(preview(result)).toEqual({ action: args.action, delivery: "not_sent" });
      expect(text(result)).toContain(frameId);
      expect(JSON.stringify(result)).not.toMatch(/检查明细|已检查|在哪儿看明细/);
    }
    const other = await controller.port.feedback!({ sessionId: "other", agentRunId: "r", callId: "c", signal: new AbortController().signal },
      { action: "say", frameId, text: "不同会话" });
    expect(other).toBe("not_selected");
    expect(provider.feedbacks[0]).toMatchObject({ x: -94.75, y: 35.25 });
    expect(provider.feedbacks[1]).toMatchObject({ marks: [{ x: -94.75, y: 35.25, x2: -49.75, y2: 65.25 }] });
    expect(provider.feedbacks).toHaveLength(4);
    expect(files.size).toBe(1);
    expect(provider.captures).toHaveLength(1);
    expect(provider.inputs).toHaveLength(0);
    const outside = await run({ action: "draw", frameId, marks: [{ ...mark, x2: 320 }] });
    expect(outside.failure?.code).toBe("out_of_bounds");
    expect(preview(await run({ action: "click", frameId, x: 30, y: 48 })).delivery).toBe("sent");
    expect((await run({ action: "say", text: "旧画面", frameId })).failure?.code).toBe("stale_frame");
    expect(provider.feedbacks).toHaveLength(4);
  } finally { await controller.dispose(); await ctx.fiber.dispose(); }
});

it("won't display over a covered target or authorize display from a recalled image", async () => {
  const { controller, provider, run, ctx } = await fixture();
  try {
    await controller.select("s");
    const covered = { ...provider.image, overlayHidden: true as const };
    provider.image = covered;
    const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
    const request = { action: "say", frameId, text: "你好" };
    expect((await run(request)).failure?.code).toBe("feedback_unavailable");
    await controller.stop("s");
    await run({ action: "recall_frame", frameId });
    expect((await run(request)).failure?.code).toBe("not_selected");
    expect(provider.feedbacks).toHaveLength(0);
  } finally { await controller.dispose(); await ctx.fiber.dispose(); }
});

it("rejects ambiguous, unbounded, unsafe or mixed input/display arguments", () => {
  const frameId = "current";
  const say = { action: "say", frameId, text: "Hi" };
  const step = { kind: "step", x: 1, y: 2, number: 1 };
  const draw = { action: "draw", frameId };
  for (const args of [
    { ...say, x: 1 }, { ...say, text: "x".repeat(81) }, { ...say, text: "a\nb" },
    { ...say, text: "https://example.com" }, { ...say, requestDirect: true },
    { ...draw, marks: Array(7).fill(step) }, { ...draw, marks: [{ ...step, number: 0 }] },
    { ...draw, marks: [{ ...step, kind: "box" }] }, { ...draw, marks: [{ ...step, action: "click" }] },
    { ...draw, marks: [{ kind: "hint", x: 1, y: 1, x2: 5, y2: 6, label: "看这里" }] },
    { action: "answer", text: "缺少帧" }, { action: "answer", frameId, text: "a\u202eb" },
  ]) expect(isComputerUseAction(args)).toBe(false);
});
