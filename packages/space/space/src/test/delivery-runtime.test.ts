import { AgentService, TaskLedger, type RunFactory } from "@actspace/agent-service";
import { MainAgentInbox } from "@actspace/agent";
import { describe, expect, it, vi } from "vitest";
import { fixture } from "./helpers.js";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Space delivery through the real AgentService scheduler", () => {
  it.each(["completed", "failed", "step-limit", "manual-pause", "pause-after-failure", "two-wakes"])(
    "delivers fresh worker results after %s without overriding a manual pause or repeated wake failures", async previous => {
      const f = await fixture(), space = f.detail.space;
      const id = space.coordinator.sessionId, workerId = space.members[0].sessionId;
      const session = f.handles.get(id)!.session, inbox = new MainAgentInbox(session);
      const harness = { harnessId: "main", generationId: "g", revision: 1 };
      const ledger = await TaskLedger.open(session);
      const { task } = await ledger.submit("prior", "delegate");
      await ledger.start(task.taskId, "old", harness, {});
      await ledger.finish("old", previous === "completed" || previous === "manual-pause" ? "completed" : "failed", { reason: previous });
      const paused = previous === "manual-pause" || previous === "pause-after-failure";
      if (paused) await ledger.pause();
      const received: string[] = [];
      const factory: RunFactory = { create: async () => ({
        execute: async () => {
          received.push(...(await inbox.claim()).map(item => String(item.content)));
          return { outcome: previous === "two-wakes" ? "failed" : "completed", value: null };
        },
        dispose: async () => {},
      }) };
      const service = new AgentService({
        openSession: f.runtime.open, harnessId: () => "main", readConfiguration: () => ({ mode: "agent" }),
        acquire: async () => ({ ...harness, scope: {} as never, context: {}, getService: <T>() => factory as T, release: async () => {} }),
        hasPendingNotifications: () => inbox.hasPendingNotifications(),
      });
      f.runtime.wakeSession = (target, options) => service.wakeSession(target, options);
      try {
        const worker = await TaskLedger.open(f.handles.get(workerId)!.session);
        for (let n = 1; n <= (previous === "two-wakes" ? 3 : 1); n++) {
          const result = await worker.submit(`worker-${n}`, { kind: "background-wake" });
          await worker.start(result.task.taskId, `fresh-${n}`, harness, {});
          await worker.finish(`fresh-${n}`, "completed", { finalText: `fresh-answer-${n}` });
          await f.service.sessionChanged(workerId);
          await service.waitForIdle(id);
        }
        expect(received).toEqual(paused ? [] : previous === "two-wakes"
          ? [expect.stringContaining("fresh-answer-1"), expect.stringContaining("fresh-answer-2")]
          : [expect.stringContaining("fresh-answer-1")]);
        const held = paused || previous === "two-wakes";
        expect((await service.snapshot(id)).paused).toBe(held);
        expect(inbox.pending()).toHaveLength(held ? 1 : 0);
      } finally { await service.dispose(); }
    },
  );

  it("uses the Worker harness/model and inserts a second message into the existing Run", async () => {
    const f = await fixture(),
      s = f.detail.space,
      id = s.members[0].sessionId,
      pause = gate(),
      entered = gate();
    const received: string[] = [],
      harnesses: string[] = [],
      configurations: unknown[] = [];
    const factory: RunFactory = {
      create: async (input) => ({
        execute: async () => {
          configurations.push(input.configuration.model);
          const inbox = new MainAgentInbox(input.session);
          received.push(...(await inbox.claim({ opensTurn: true })).map((item) => String(item.content)));
          entered.resolve();
          await pause.promise;
          received.push(...(await inbox.claim()).map((item) => String(item.content)));
          return { outcome: "completed", value: { reason: "completed", finalText: "done" } };
        },
        dispose: async () => {},
      }),
    };
    const service = new AgentService({
      openSession: f.runtime.open,
      harnessId: (session) => f.handles.get(session.header.sessionId)!.raw.ownerAgentId ?? "main",
      acquire: async (harnessId) => {
        harnesses.push(harnessId);
        return {
          harnessId,
          generationId: "g1",
          revision: 1,
          scope: {} as never,
          context: {},
          getService: () => factory as never,
          release: async () => {},
        };
      },
      readConfiguration: async (session) => ({
        mode: "agent",
        model: (await f.roster.get(f.handles.get(session.header.sessionId)!.raw.ownerAgentId!))!.model!.model,
      }),
      hasPendingNotifications: (session) => new MainAgentInbox(session).hasPendingNotifications(),
    });
    const wake = vi.fn((sessionId, options) => service.wakeSession(sessionId, options));
    f.runtime.wakeSession = wake;
    try {
      f.cold.add(id);
      const request = {
        kind: "agent" as const,
        spaceId: s.id,
        from: { kind: "coordinator" as const },
        to: [{ kind: "agent" as const, agentId: f.agent.id }],
        text: "first",
      };
      await f.service.deliver(request);
      await entered.promise;
      await f.service.deliver({ ...request, text: "second" });
      pause.resolve();
      await service.waitForIdle(id);
      expect(f.opened).toEqual([id]);
      expect(harnesses).toEqual([f.agent.id]);
      expect(configurations).toEqual([f.agent.model!.model]);
      expect(received).toHaveLength(2);
      expect(received[0]).toContain("first");
      expect(received[1]).toContain("second");
      expect((await service.snapshot(id)).runs).toHaveLength(1);
      expect(new MainAgentInbox(f.handles.get(id)!.session).pending()).toHaveLength(0);
    } finally {
      pause.resolve();
      await service.dispose();
    }
  });
});
