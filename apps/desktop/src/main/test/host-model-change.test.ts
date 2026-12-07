import { describe, expect, it, vi } from "vitest";
import { HostError } from "@actspace/shared/host-protocol";
import type { HostModelProgress } from "@actspace/shared";
import { HostModelChanges, classifyModelChangeError } from "../remote-hosts/model-change";

const request = { hostId: "h1", requestId: "r1", source: null };

/** 假的连接表和目录：测试里手动「断开 / 重连 / 重读 describe」。 */
function fixture(setModel: (params: unknown) => Promise<unknown>, extra: { state?: string; timeoutMs?: number; resolve?: () => unknown } = {}) {
  let state = extra.state ?? "connected", described = 1;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const registry = {
    list: () => [{ id: "c1", hostId: "h1", state }] as never,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    call: vi.fn(async (_hostId: string, _method: "host.setModel", params: Readonly<Record<string, unknown>>) => setModel(params)),
    reconnect: vi.fn(async () => undefined),
  };
  const hands = { describedCount: () => described, subscribe: registry.subscribe };
  const events: HostModelProgress[] = [];
  const models = { resolve: vi.fn(extra.resolve ?? (() => ({ providerId: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", key: "sk" }))) };
  const changes = new HostModelChanges({ registry, hands, models: models as never, emit: p => events.push(p), timeoutMs: extra.timeoutMs ?? 2000, pollMs: 5 });
  return {
    changes, registry, events, models,
    drop: () => { state = "offline"; notify(); },
    back: () => { state = "connected"; described += 1; notify(); },
  };
}
const busy = new HostError("CONFLICT", "HOST_BUSY: runs=1 subagents=0 background=0 tools=0", true);

describe("HostModelChanges", () => {
  it("walks write → restart → reconnect and completes once the server is back and describe is re-read", async () => {
    const f = fixture(async () => ({ restart: "scheduled" }));
    const done = f.changes.run(request);
    await vi.waitFor(() => expect(f.events.some(e => e.stage === "restart" && e.state === "running")).toBe(true));
    f.drop();
    await vi.waitFor(() => expect(f.events.some(e => e.stage === "reconnect" && e.state === "running")).toBe(true));
    expect(f.registry.reconnect).toHaveBeenCalledWith("c1");
    f.back();
    const last = await done;
    expect(last).toMatchObject({ requestId: "r1", stage: "reconnect", state: "completed" });
    expect(last.elapsedMs).toHaveLength(3);
    expect(f.events.map(e => `${e.stage}:${e.state}`)).toEqual(["write:running", "restart:running", "reconnect:running", "reconnect:completed"]);
    expect(f.registry.call).toHaveBeenCalledWith("h1", "host.setModel", { model: expect.objectContaining({ providerId: "deepseek" }) });
  });

  it("treats a fast restart (describe re-read before the drop was seen) as done", async () => {
    const f = fixture(async () => ({ restart: "scheduled" }));
    const done = f.changes.run(request);
    await vi.waitFor(() => expect(f.events.some(e => e.stage === "restart")).toBe(true));
    f.back();
    await expect(done).resolves.toMatchObject({ state: "completed" });
  });

  it("sends null for a removal", async () => {
    const f = fixture(async () => ({ restart: "scheduled" }), { resolve: () => null });
    const done = f.changes.run(request);
    await vi.waitFor(() => expect(f.registry.call).toHaveBeenCalled());
    expect(f.registry.call).toHaveBeenCalledWith("h1", "host.setModel", { model: null });
    f.back();
    await done;
  });

  it("stops at 写入配置 with busy when the server has work in flight", async () => {
    const f = fixture(async () => { throw busy; });
    await expect(f.changes.run(request)).resolves.toMatchObject({ stage: "write", state: "failed", failure: { code: "busy" } });
  });

  it("stops at 写入配置 with the server's reason when validation fails", async () => {
    const f = fixture(async () => { throw new Error("Invalid model configuration: baseUrl must be https"); });
    await expect(f.changes.run(request)).resolves.toMatchObject({ stage: "write", state: "failed", failure: { code: "rejected", message: "baseUrl must be https" } });
  });

  it("stops at 重启服务 with manual when the server is not under systemd", async () => {
    const f = fixture(async () => ({ restart: "manual" }));
    await expect(f.changes.run(request)).resolves.toMatchObject({ stage: "restart", state: "manual" });
  });

  it("fails at 重新连接 with not-reconnected when the server does not come back in time", async () => {
    const f = fixture(async () => ({ restart: "scheduled" }), { timeoutMs: 60 });
    const done = f.changes.run(request);
    await vi.waitFor(() => expect(f.events.some(e => e.stage === "restart")).toBe(true));
    f.drop();
    await expect(done).resolves.toMatchObject({ stage: "reconnect", state: "failed", failure: { code: "not-reconnected" } });
  });

  it("fails at 写入配置 without calling the server when the source cannot be resolved or the server is not connected", async () => {
    const bad = fixture(async () => ({}), { resolve: () => { throw new Error("本机没有这个连接。"); } });
    await expect(bad.changes.run(request)).resolves.toMatchObject({ stage: "write", state: "failed", failure: { code: "error", message: "本机没有这个连接。" } });
    const off = fixture(async () => ({}), { state: "offline" });
    await expect(off.changes.run(request)).resolves.toMatchObject({ state: "failed", failure: { code: "error" } });
    expect(bad.registry.call).not.toHaveBeenCalled();
    expect(off.registry.call).not.toHaveBeenCalled();
  });

  it("refuses a second change on the same server while one is running", async () => {
    let release: (value: unknown) => void = () => undefined;
    const f = fixture(() => new Promise(resolve => { release = resolve; }));
    const first = f.changes.run(request);
    await expect(f.changes.run({ ...request, requestId: "r2" })).resolves.toMatchObject({ requestId: "r2", state: "failed", failure: { code: "error" } });
    release({ restart: "manual" });
    await expect(first).resolves.toMatchObject({ state: "manual" });
  });
});

describe("classifyModelChangeError", () => {
  it("never carries server or network wording out except the validation reason", () => {
    expect(classifyModelChangeError(busy)).toEqual({ code: "busy" });
    expect(classifyModelChangeError(new HostError("CONFLICT", "another change in progress", true))).toMatchObject({ code: "error" });
    expect(classifyModelChangeError(new Error("Host connection lost"))).toMatchObject({ code: "error", message: expect.stringContaining("没有收到服务器的回复") });
    expect(classifyModelChangeError(new Error("ECONNRESET sk-secret"))).toEqual({ code: "error", message: "写入失败，请重试。" });
  });
});
