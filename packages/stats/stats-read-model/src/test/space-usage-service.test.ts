// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

// 假 Worker：记下收到的消息类型；space-query 第一次可以按测试要求报「schema 不对」。
const calls = vi.hoisted(() => ({ types: [] as string[], schemaFailures: 0 }));
const SAMPLE = { spaceId: "spc_a", sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } };
vi.mock("node:worker_threads", () => {
  class FakeWorker {
    #listeners: ((reply: unknown) => void)[] = [];
    on(name: string, listener: (reply: unknown) => void) { if (name === "message") this.#listeners.push(listener); return this; }
    postMessage(message: { id: string; type: string }) {
      calls.types.push(message.type);
      const send = (payload: Record<string, unknown>) => queueMicrotask(() => { for (const listener of this.#listeners) listener({ id: message.id, ...payload }); });
      if (message.type === "space-query" && calls.schemaFailures > 0) { calls.schemaFailures--; send({ ok: false, error: "Usage read model schema mismatch; rebuild required." }); }
      else if (message.type === "space-query") send({ ok: true, result: SAMPLE });
      else send({ ok: true, result: { revision: null, fingerprint: "f" } });
    }
    terminate() { return Promise.resolve(0); }
  }
  return { Worker: FakeWorker };
});

const { UsageReadModelService } = await import("../usage-read-model.js");
const reader = { globalSessionSummaries: async () => [], readSessionEventBatch: async () => ({ events: [], cursor: "", done: true }), inspectSession: async () => { throw new Error("unused"); }, inspectSessionEvents: async () => [] };

describe("getSpaceUsage", () => {
  it("同步完有变化的会话后查一次 space-query 并原样返回", async () => {
    calls.types.length = 0;
    const service = new UsageReadModelService(reader as never, "/nonexistent-space-usage-test");
    expect(await service.getSpaceUsage("spc_a")).toEqual(SAMPLE);
    expect(calls.types.filter(type => type === "space-query")).toHaveLength(1);
    await service.dispose();
  });

  it("库的 schema 对不上：重建一次再查，不回退", async () => {
    calls.types.length = 0; calls.schemaFailures = 1;
    const service = new UsageReadModelService(reader as never, "/nonexistent-space-usage-test");
    expect(await service.getSpaceUsage("spc_a")).toEqual(SAMPLE);
    expect(calls.types).toContain("reset-database");
    expect(calls.types.filter(type => type === "space-query")).toHaveLength(2);
    await service.dispose();
  });

  it("查询一直失败就把错误抛给调用方", async () => {
    calls.types.length = 0; calls.schemaFailures = 5;
    const service = new UsageReadModelService(reader as never, "/nonexistent-space-usage-test");
    await expect(service.getSpaceUsage("spc_a")).rejects.toThrow(/schema/);
    calls.schemaFailures = 0;
    await service.dispose();
  });
});
