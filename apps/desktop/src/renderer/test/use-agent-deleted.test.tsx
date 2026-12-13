import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { markAgentDeleted, refreshAgent, resetAgentCache, useAgent } from "../components/space/model/use-roster";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); resetAgentCache(); });

// 《Agent 与名册》：删除成功后，所有看着这个 Agent 的地方立即变成已删除，不依赖刷新。
describe("useAgent 在名册删除之后", () => {
  it("名册还没到时按 id 读过（缓存里是在的记录），名册随后到、再收到删除：每个用到它的地方立即是 missing", async () => {
    const record = { schemaVersion: 1, id: "agt_fe", name: "前端", description: "", avatar: 0, model: null, scope: "global", origin: "user", createdAt: "2026-06-01T00:00:00.000Z" };
    let release: () => void = () => undefined;
    const rosterGate = new Promise<void>((resolve) => { release = resolve; });
    const handle = setupBridge({
      "agents.watch": async (on: boolean) => { await rosterGate; return { ok: true, value: on ? [record] : [] }; },
      "agents.get": async () => ({ ok: true, value: record }),
    }, "space");
    const sidebar = renderHook(() => useAgent("agt_fe"));
    const conversation = renderHook(() => useAgent("agt_fe"));
    await waitFor(() => expect(sidebar.result.current.status).toBe("ready"));
    act(() => release());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(sidebar.result.current.status).toBe("ready");
    act(() => handle.emit("agentsChanged", { type: "change", change: { type: "removed", agentId: "agt_fe" } }));
    await waitFor(() => expect(sidebar.result.current.status).toBe("missing"));
    expect(conversation.result.current.status).toBe("missing");
  });

  it("markAgentDeleted 叫醒所有正在看它的地方，读取途中到达的旧结果不会盖掉它", async () => {
    let finish: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    setupBridge({
      "agents.get": async () => { await slow; return { ok: true, value: { id: "agt_slow", name: "慢", scope: "local" } }; },
    }, "space");
    const a = renderHook(() => useAgent("agt_slow"));
    const b = renderHook(() => useAgent("agt_slow"));
    expect(a.result.current.status).toBe("loading");
    act(() => markAgentDeleted("agt_slow"));
    expect(a.result.current.status).toBe("missing");
    expect(b.result.current.status).toBe("missing");
    await act(async () => { finish(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(a.result.current.status).toBe("missing");
  });
});

describe("refreshAgent", () => {
  it("重新确认后覆盖缓存并通知所有用到它的地方；这次读不到就保持现状", async () => {
    let record: unknown = { id: "agt_local", name: "局部", scope: "local" };
    let fail = false;
    setupBridge({ "agents.get": async () => (fail ? { ok: false, code: "INTERNAL", message: "x" } : { ok: true, value: record }) }, "space");
    const a = renderHook(() => useAgent("agt_local"));
    const b = renderHook(() => useAgent("agt_local"));
    await waitFor(() => expect(a.result.current.status).toBe("ready"));
    expect(b.result.current.status).toBe("ready");
    fail = true;
    await act(async () => { await refreshAgent("agt_local"); });
    expect(a.result.current.status).toBe("ready");
    fail = false; record = null;
    await act(async () => { await refreshAgent("agt_local"); });
    expect(a.result.current.status).toBe("missing");
    expect(b.result.current.status).toBe("missing");
  });
});
