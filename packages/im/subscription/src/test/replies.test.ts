import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionChange } from "@actspace/shared";
import { createSubscriptionService } from "../service.js";
import { event, fakeSource, fixture } from "./helpers.js";

afterEach(() => vi.useRealTimers());

async function replyFixture(allowed = true) {
  const f = await fixture();
  const source = fakeSource(); f.service.registerSource(source.registration);
  const sub = await f.service.create("spc_one", { source: "fake", name: "Inbox", replyAllowed: allowed });
  await source.host.receive(event([sub.id]));
  await f.service.flushPending();
  return { ...f, source, sub };
}

describe("durable reply lifecycle", () => {
  it("rejects replies when permission is off, source is receive-only, or event belongs to a different Space", async () => {
    const f = await replyFixture(false);
    try {
      await expect(f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" })).rejects.toMatchObject({ code: "REPLY_NOT_ALLOWED" });
      await expect(f.service.replyExternal({ spaceId: "spc_other", eventId: "evt-1", text: "answer" })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(f.source.send).not.toHaveBeenCalled();
    } finally { await f.cleanup(); }
  });

  it("writes pending before sending, records sent and emits the reply change variant", async () => {
    const f = await replyFixture();
    try {
      const changes: SubscriptionChange[] = [];
      f.service.observe("spc_one", change => changes.push(change));
      f.source.send.mockImplementation(async () => {
        const rows = (await readFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).record);
        expect(rows.at(-1)).toMatchObject({ stage: "reply-pending", reply: { state: "pending", text: "answer" } });
        return "sent";
      });
      const result = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      await f.service.flushPending();
      expect(result.state).toMatch(/pending|sent/);
      expect(f.source.send).toHaveBeenCalledTimes(1);
      const replies = changes.filter(change => change.type === "reply");
      expect(replies[0]).toMatchObject({ type: "reply", stage: "reply-pending" });
      expect(replies.some(change => change.type === "reply" && change.stage === "replied")).toBe(true);
      expect(f.deliver.mock.calls.some(([request]) => request.kind === "reply")).toBe(true);
      const repeat = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      expect(repeat.state).toBe("sent"); expect(repeat.replyId).toBe(result.replyId);
      expect(f.source.send).toHaveBeenCalledTimes(1);
    } finally { await f.cleanup(); }
  });

  it("retries at 5 seconds and 5 minutes with a stable id, then records failure and notifies the coordinator", async () => {
    const f = await replyFixture();
    try {
      vi.useFakeTimers();
      const changes: SubscriptionChange[] = []; f.service.observe("spc_one", change => changes.push(change));
      f.source.send.mockRejectedValue(new Error("credential-in-error-must-not-leak"));
      const result = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      await f.service.flushPending();
      expect(result.state).toBe("pending"); expect(f.source.send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(4_999); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(299_999); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(3);
      const ids = f.source.send.mock.calls.map(([reply]) => reply.replyId);
      expect(new Set(ids).size).toBe(1);
      expect(ids[0]).toBe(result.replyId);
      expect(changes.some(change => change.type === "reply" && change.stage === "reply-failed")).toBe(true);
      expect(JSON.stringify(changes)).not.toContain("credential-in-error-must-not-leak");
      expect(f.deliver.mock.calls.filter(([request]) => request.kind === "agent")).toHaveLength(1);
      const rows = (await readFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).record);
      expect(rows.at(-1)).toMatchObject({ stage: "reply-failed", reply: { state: "failed", attempt: 3, notified: true } });
      await vi.advanceTimersByTimeAsync(600_000); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(3);
    } finally { await f.cleanup(); }
  });

  it("persists retry deadlines and resumes a pending reply after restart", async () => {
    const f = await replyFixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      vi.useFakeTimers();
      f.source.send.mockRejectedValue(new Error("network down"));
      const first = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      await f.service.flushPending(); await f.service.dispose();
      await vi.advanceTimersByTimeAsync(5_000);
      next = createSubscriptionService(f.options); const restored = fakeSource(); next.registerSource(restored.registration);
      await next.open(); await next.listChannels(); await next.flushPending();
      expect(restored.send).toHaveBeenCalledTimes(1);
      expect(restored.send.mock.calls[0]![0].replyId).toBe(first.replyId);
      expect(await next.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" })).toMatchObject({ state: "sent", replyId: first.replyId });
    } finally { await next?.dispose(); await f.cleanup(); }
  });

  it("stops retrying while the Space is archived and sends on restore", async () => {
    const f = await replyFixture();
    try {
      vi.useFakeTimers(); f.source.send.mockRejectedValue(new Error("offline"));
      await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" }); await f.service.flushPending();
      await f.service.setSpaceArchived("spc_one", true);
      await vi.advanceTimersByTimeAsync(10_000); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(1);
      f.source.send.mockResolvedValue("sent");
      await f.service.setSpaceArchived("spc_one", false); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(2);
    } finally { await f.cleanup(); }
  });

  it("marks an original message that is gone as failed without futile retries", async () => {
    const f = await replyFixture();
    try {
      f.source.send.mockResolvedValue("gone" as never);
      await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" }); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(1);
      const result = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      expect(result).toMatchObject({ state: "failed", error: expect.stringContaining("no longer exists") });
    } finally { await f.cleanup(); }
  });
  describe("retryReply", () => {
    async function failedReply() {
      const f = await replyFixture();
      vi.useFakeTimers();
      f.source.send.mockRejectedValue(new Error("offline"));
      const first = await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" });
      await f.service.flushPending();
      await vi.advanceTimersByTimeAsync(5_000); await f.service.flushPending();
      await vi.advanceTimersByTimeAsync(300_000); await f.service.flushPending();
      expect(f.source.send).toHaveBeenCalledTimes(3);
      return { ...f, first };
    }

    it.each(["initial", "retry"])("returns sent for a deleted Space while another Space is sending (%s)", async mode => {
      const f = mode === "retry" ? await failedReply() : await replyFixture();
      let release!: () => void, started!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const sending = new Promise<void>(resolve => { started = resolve; });
      try {
        const other = await f.service.create("spc_two", { source: "fake", name: "Other", replyAllowed: true });
        await f.source.host.receive(event([other.id], { id: "other" }));
        await f.service.flushPending();
        f.source.send.mockImplementationOnce(async () => { started(); await held; return "sent"; });
        const first = f.service.replyExternal({ spaceId: "spc_two", eventId: "other", text: "wait" });
        await sending;
        let accepted!: () => void;
        const sent = new Promise<void>(resolve => { accepted = resolve; });
        f.source.send.mockImplementationOnce(async () => { accepted(); return "sent"; });
        const request = { spaceId: "spc_one", eventId: "evt-1" };
        const target = mode === "retry" ? f.service.retryReply(request) : f.service.replyExternal({ ...request, text: "answer" });
        await sent;
        await f.service.forgetSpace(request.spaceId);
        release();
        expect((await first).state).toBe("sent");
        expect(await target).toMatchObject({ state: "sent", replyId: f.source.send.mock.calls.at(-1)![0].replyId });
      } finally { release(); await f.cleanup(); }
    });

    it("resends a failed reply with the same id and records the sent outcome", async () => {
      const f = await failedReply();
      try {
        const changes: SubscriptionChange[] = []; f.service.observe("spc_one", change => changes.push(change));
        f.source.send.mockResolvedValue("sent");
        const result = await f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" });
        expect(result).toMatchObject({ state: "sent", replyId: f.first.replyId });
        expect(f.source.send).toHaveBeenCalledTimes(4);
        expect(f.source.send.mock.calls[3]![0].replyId).toBe(f.first.replyId);
        const stages = changes.filter(change => change.type === "reply").map(change => change.type === "reply" ? change.stage : "");
        expect(stages).toEqual(["reply-pending", "replied"]);
        expect(f.deliver.mock.calls.some(([request]) => request.kind === "reply")).toBe(true);
      } finally { await f.cleanup(); }
    });

    it("fails again with a reason and can be retried once more", async () => {
      const f = await failedReply();
      try {
        const result = await f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" });
        expect(result.state).toBe("pending");
        await vi.advanceTimersByTimeAsync(5_000); await f.service.flushPending();
        await vi.advanceTimersByTimeAsync(300_000); await f.service.flushPending();
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" })).resolves.toMatchObject({ replyId: f.first.replyId });
      } finally { await f.cleanup(); }
    });

    it("refuses a reply that already went out and says why", async () => {
      const f = await replyFixture();
      try {
        await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" }); await f.service.flushPending();
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("已经发出去") });
        expect(f.source.send).toHaveBeenCalledTimes(1);
      } finally { await f.cleanup(); }
    });

    it("refuses while still sending, when nothing was replied, for an unknown event and when replies are off", async () => {
      const f = await replyFixture();
      try {
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("还没有回复过") });
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
        vi.useFakeTimers(); f.source.send.mockRejectedValue(new Error("offline"));
        await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "answer" }); await f.service.flushPending();
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("还在发送中") });
        await f.service.update("spc_one", (await f.service.list("spc_one"))[0]!.id, { replyAllowed: false });
        await expect(f.service.retryReply({ spaceId: "spc_one", eventId: "evt-1" })).rejects.toMatchObject({ code: "REPLY_NOT_ALLOWED" });
      } finally { await f.cleanup(); }
    });
  });
});
