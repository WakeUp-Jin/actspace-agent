import { expect, it, vi } from "vitest";
import { createCompactionTransaction, createCoreCodecRegistry, SessionJournal } from "@actspace/session-journal";
import { begin, capture, frame, name, next, otherImages, pluginId, request, result } from "./tool-images-fixture.js";

it("selects F4–F6 in their original tool results while preserving ordinary attachments, other tool images and the Journal", async () => {
  const journal = begin();
  capture(journal, 5);
  otherImages(journal);
  const surface = journal.surface;
  const read = vi.fn(() => "image/png");
  const { images, messages } = await request(journal, "next", { read });
  expect(images).toEqual(["image-4", "image-5", "attachment", "image-6", "browser", "file"]);
  expect(messages.slice(-4).map(message => [message.role, message.callId])).toEqual([
    ["assistant", undefined], ["tool", "call-6"], ["tool", "browser"], ["tool", "file"],
  ]);
  expect(read.mock.calls.map(args => args[0])).toEqual(["image-6", "image-5", "image-4"]);
  expect(JSON.stringify(messages)).toContain("capture F1");
  expect(JSON.stringify(messages)).not.toMatch(/imageHistory|sha256|host.path/);
  expect(journal.surface).toBe(surface);
  expect(JSON.stringify(surface)).toContain("image-1");
  expect((await request(journal, "disabled", { disabled: true })).images).toEqual(["attachment", "browser", "file"]);
  expect((await request(journal, "other", { sessionId: "copy" })).images).toEqual(["attachment", "browser", "file"]);
});

it("honors the active Journal stream when it rejects otherwise valid capture and recall blocks", async () => {
  const journal = begin();
  capture(journal, 1);
  result(journal, "recall", frame(1, "recall"));
  next(journal, "initial", "review");
  const stream = journal.toolImages.stream("s", pluginId, name)!;
  const match = vi.fn<typeof stream.match>(() => undefined);
  Object.assign(stream, { match });
  const read = vi.fn(() => "image/png");
  expect((await request(journal, "review", { read })).images).toEqual([]);
  expect(match.mock.calls.map(args => args[0])).toEqual(["call-1", "recall"]);
  expect(read).not.toHaveBeenCalled();
});

it("pins just the last explicit recall for one Step and its retries, then restores normal selection", async () => {
  const journal = begin();
  capture(journal);
  result(journal, "recall-other", frame(2, "recall"));
  result(journal, "recall-1", frame(1, "recall"));
  next(journal, "initial", "review");
  const stream = journal.toolImages.stream("s", pluginId, name)!;
  expect(stream.match("recall-1", frame(2, "recall"))).toBeUndefined();
  for (const requestId of ["first", "retry"]) {
    const read = vi.fn(() => "image/png");
    const { images, messages } = await request(journal, "review", { requestId, read });
    expect(images).toEqual(["image-5", "image-6", "image-1"]);
    expect(messages.at(-1)).toMatchObject({ role: "tool", callId: "recall-1" });
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledWith("image-1", expect.objectContaining({
      pluginId, name, sessionId: "s", callId: "call-1", artifact: frame(1).artifact, kind: "capture",
    }));
  }
  next(journal, "review", "normal");
  expect((await request(journal, "normal")).images).toEqual(["image-4", "image-5", "image-6"]);
  result(journal, "again", frame(6, "recall"));
  result(journal, "repeat", frame(6, "recall"));
  next(journal, "normal", "duplicate");
  const recalled = await request(journal, "duplicate");
  expect(recalled.images).toEqual(["image-5", "image-6"]);
  expect(recalled.messages.at(-1)).toMatchObject({ callId: "repeat", content: [{ type: "text" }, { type: "image" }] });
  expect(journal.toolImages.stream("s", pluginId, name)?.page(10)?.records).toHaveLength(6);
});

it("keeps compacted originals addressable after restart and does not resurrect old recall requests", async () => {
  const journal = begin();
  capture(journal);
  result(journal, "previous", frame(4, "recall"));
  next(journal, "initial", "old");
  next(journal, "old", "new");
  journal.appendMany(createCompactionTransaction({
    surface: journal.surface, start: 0, end: 4, compactionId: "compact", summaryDigest: "summary",
    summary: { kind: "user", messageId: "summary", content: "Summary" }, contributorIds: [],
    replacedTokens: { conversation: 2000, summarizedConversation: 0 }, estimatorVersion: "test",
  }));
  const reopened = new SessionJournal({ registry: createCoreCodecRegistry(), seed: journal.events });
  expect((await request(reopened, "new")).images).toEqual(["image-5", "image-6"]);
  expect(reopened.toolImages.stream("s", pluginId, name)?.get("F1")?.artifact).toEqual(frame(1).artifact);
  result(reopened, "restore", frame(1, "recall"));
  next(reopened, "new", "after");
  expect((await request(reopened, "after")).images).toEqual(["image-5", "image-6", "image-1"]);
});

it("fills slots after missing or corrupt images, never substitutes a failed recall and limits failed probes", async () => {
  const journal = begin();
  capture(journal, 20);
  const read = vi.fn((id: string) => {
    if (id === "image-20" || id === "image-1") throw new Error("/host/path");
    return id === "image-18" ? "text/plain" : "image/png";
  });
  const ordinary = await request(journal, "initial", { read });
  expect(ordinary.images).toEqual(["image-16", "image-17", "image-19"]);
  expect(read).toHaveBeenCalledTimes(5);
  result(journal, "missing", frame(1, "recall"));
  next(journal, "initial", "review");
  const review = await request(journal, "review", { read });
  expect(review.messages.at(-1)).toMatchObject({ content: [{ type: "text" }, { type: "text", text: expect.stringContaining("unavailable") }] });
  expect(JSON.stringify(review.messages)).not.toContain("/host/path");
  next(journal, "review", "after");
  const broken = vi.fn(() => { throw new Error(); });
  expect((await request(journal, "after", { read: broken })).images).toEqual([]);
  expect(broken).toHaveBeenCalledTimes(12);
  expect((await request(journal, "after")).images).toEqual(["image-18", "image-19", "image-20"]);
});
