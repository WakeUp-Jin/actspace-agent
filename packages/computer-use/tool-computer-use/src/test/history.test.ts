import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { fakeComputerUseImage } from "@actspace/computer-use/testing";
import { createCompactionTransaction, createCoreCodecRegistry, SessionJournal } from "@actspace/session-journal";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { TOOL_RESULT_MODEL_OUTPUT_MIN_CHARS } from "@actspace/tool-runtime";
import { fixture, preview, text } from "./fixture.js";

it("pages through the original captures after compaction, restart and stop without rereading PNGs", async () => {
  const { controller, provider, run, verified, files, ctx, session } = await fixture();
  await controller.select("s");
  const ids: string[] = [];
  for (let n = 1; n <= 23; n++) {
    provider.image = fakeComputerUseImage(320, 200, n);
    const result = await run({ action: "screenshot" });
    ids.push(preview(result).frame!.frameId);
  }
  await controller.stop("s");
  const journal = session.journal;
  journal.appendMany(createCompactionTransaction({
    surface: journal.surface, start: 0, end: 20, compactionId: "compact", summaryDigest: "summary",
    summary: { kind: "user", messageId: "summary", content: "Window task" }, contributorIds: [],
    replacedTokens: { conversation: 2000, summarizedConversation: 0 }, estimatorVersion: "test",
  }));
  expect(journal.surface.entries).toHaveLength(4);
  session.journal = new SessionJournal({ registry: createCoreCodecRegistry(), seed: journal.events });
  const first = await run({ action: "list_frames" });
  expect(first.artifacts).toHaveLength(0);
  expect(first.modelOutput).toHaveLength(1);
  expect(text(first)).not.toContain("file-");
  const cursor = text(first).split("nextCursor=")[1];
  expect(cursor).toBe(ids[3]);
  const second = await run({ action: "list_frames", cursor, limit: 3 });
  expect(text(second)).toContain("nextCursor=null");
  const rows = (...pages: (typeof first)[]) => pages.flatMap(page => text(page).split("\n")
    .filter(line => line.includes("\tscreenshot\tnot_sent")).map(line => line.split("\t")[0]));
  expect(rows(first, second)).toEqual([...ids].reverse());
  const short = await run({ action: "list_frames", limit: 50 });
  expect(text(short).length).toBeLessThanOrEqual(TOOL_RESULT_MODEL_OUTPUT_MIN_CHARS);
  const next = text(short).split("nextCursor=")[1];
  expect(next).toBe(rows(short).at(-1));
  const tail = await run({ action: "list_frames", cursor: next });
  expect(rows(short, tail)).toEqual([...ids].reverse());
  expect(text(tail)).toContain("nextCursor=null");
  expect(verified).toEqual([]);
  const recalled = await run({ action: "recall_frame", frameId: ids[0] });
  expect(verified).toMatchObject([{ callId: "call-1", frameId: ids[0], sessionId: "s" }]);
  expect(preview(recalled)).toMatchObject({ action: "recall_frame", delivery: "not_sent", frame: { historical: true, frameId: ids[0], artifactId: "file-1" } });
  expect(text(recalled)).toContain(preview(recalled).frame?.capturedAt);
  expect(recalled.artifacts[0].sha256).toBe(createHash("sha256").update(fakeComputerUseImage(320, 200, 1).bytes).digest("hex"));
  expect((await run({ action: "click", x: 0, y: 0, frameId: ids[22] })).failure?.code).toBe("not_selected");
  expect(text(await run({ action: "list_frames", limit: 1 }))).toContain("nextCursor=" + ids[22]);
  expect(provider.captures).toHaveLength(23);
  expect(provider.inputs).toEqual([]);
  expect(files.size).toBe(23);
  await ctx.fiber.dispose();
});

it("rejects bad page bounds and untrusted IDs, and leaves the current frame usable after a recall", async () => {
  const { controller, run, provider, ctx, verified } = await fixture();
  expect(text(await run({ action: "list_frames" }))).toContain("nextCursor=null");
  await controller.select("s");
  const first = preview(await run({ action: "screenshot" })).frame!;
  const second = preview(await run({ action: "screenshot" })).frame!;
  for (const args of [
    { action: "list_frames", limit: 0 }, { action: "list_frames", limit: 51 },
    { action: "list_frames", cursor: "forged" }, { action: "recall_frame", frameId: "/tmp/input" },
    { action: "recall_frame", frameId: first.artifactId }, { action: "recall_frame", frameId: "forged" },
  ]) expect((await run(args)).status).not.toBe("completed");
  expect(verified).toHaveLength(0);
  expect((await run({ action: "recall_frame", frameId: first.frameId })).status).toBe("completed");
  for (const input of [
    { action: "click", x: 0, y: 0 }, { action: "key", key: "Enter" },
    { action: "drag", from: { x: 0, y: 1 }, to: { x: 1, y: 0 } },
  ]) expect((await run({ ...input, frameId: first.frameId })).failure?.code).toBe("stale_frame");
  expect(provider.captures).toHaveLength(2);
  expect(provider.inputs).toHaveLength(0);
  expect((await run({ action: "move", frameId: second.frameId, x: 9, y: 9 })).status).toBe("completed");
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("rejects another session, an ordinary attachment, corrupt/missing bytes and a rewind even if files survive", async () => {
  const { controller, run, session, provider, files, verified, ctx, state } = await fixture();
  await controller.select("s");
  const first = preview(await run({ action: "screenshot" })).frame!;
  const before = session.journal.events;
  const last = preview(await run({ action: "screenshot" })).frame!;
  const request = { action: "recall_frame", frameId: last.frameId };
  state.sessionId = "copy";
  expect((await run(request)).failure?.code).toBe("frame_unavailable");
  expect(text(await run({ action: "list_frames" }))).not.toContain(last.frameId);
  expect(verified).toHaveLength(0);
  state.sessionId = "s";
  const original = files.get(last.artifactId)!;
  files.set(last.artifactId, { ...original, owner: { ...original.owner, name: "attachment" } });
  expect((await run(request)).failure?.code).toBe("frame_unavailable");
  files.set(last.artifactId, { ...original, bytes: new Uint8Array([1, 2]) });
  expect((await run(request)).failure?.code).toBe("frame_unavailable");
  files.delete(last.artifactId);
  expect((await run(request)).failure?.code).toBe("frame_unavailable");
  files.set(last.artifactId, original);
  session.journal = new SessionJournal({ registry: createCoreCodecRegistry(), seed: before });
  session.journal.append(coreEvent("session/rewound", { cutSeq: before.length, droppedThroughSeq: before.length + 2, runId: "run", archive: "recovery/old.jsonl", rewoundAt: new Date().toISOString() }));
  expect((await run(request)).failure?.code).toBe("frame_unavailable");
  expect((await run({ action: "list_frames", cursor: last.frameId })).failure?.code).toBe("frame_unavailable");
  expect((await run({ action: "key", key: "Enter", frameId: last.frameId })).failure?.code).toBe("stale_frame");
  expect(provider.inputs).toHaveLength(0);
  expect(verified).toHaveLength(3);
  expect((await run({ ...request, frameId: first.frameId })).status).toBe("completed");
  expect(provider.captures).toHaveLength(2);
  await controller.dispose();
  await ctx.fiber.dispose();
});
