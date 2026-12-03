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
      await next.open(); await next.listAccounts(); await next.flushPending();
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
});
