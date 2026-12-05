import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PendingApprovalInfo, SpaceDetail } from "@actspace/shared";
import { awaitingElsewhere, useApprovalQueue, type ApprovalItem } from "../components/space/dock/use-approval-queue";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { setupBridge } from "./helpers/bridge";

let detail: SpaceDetail | null = null;
vi.mock("../components/space/model/space-store-registry", () => ({ useSpaceModel: () => ({ detail }) }));

const approval = (requestId: string, createdAt: number, hostId?: string): PendingApprovalInfo =>
  ({ requestId, toolName: "bash", summary: requestId, reason: "", createdAt, expiresAt: createdAt + 1000, ...(hostId ? { hostId } : {}) }) as PendingApprovalInfo;

const item = (tabKey: string, key = tabKey): ApprovalItem =>
  ({ key, tabKey, agentName: tabKey, avatar: 1, local: false, sessionId: `ses_${tabKey}`, approval: approval(key, 1) });

const waitingDetail = (): SpaceDetail => ({
  space: { id: "spc_1", avatar: 2, coordinator: { sessionId: "ses_coord", model: null } },
  coordinator: { sessionId: "ses_coord", model: null, status: "idle" },
  members: [{ agentId: "a", sessionId: "ses_a", name: "甲", description: "", avatar: 1, local: false, status: "awaiting-decision" }],
}) as unknown as SpaceDetail;

beforeEach(() => { detail = null; });
afterEach(() => cleanup());

describe("awaitingElsewhere", () => {
  const items = [item("a"), item(COORD_TAB), item("b"), item("a", "a2")];

  it("排除当前标签的审批，保持原顺序", () => {
    expect(awaitingElsewhere(items, "a").map((i) => i.key)).toEqual([COORD_TAB, "b"]);
    expect(awaitingElsewhere(items, COORD_TAB).map((i) => i.key)).toEqual(["a", "b", "a2"]);
  });

  it("当前标签不在列表里：全部都是「别处」；空列表给空", () => {
    expect(awaitingElsewhere(items, "zzz")).toHaveLength(4);
    expect(awaitingElsewhere([], "a")).toEqual([]);
  });

  it("不改原数组", () => {
    const copy = [...items];
    awaitingElsewhere(items, "a");
    expect(items).toEqual(copy);
  });
});

describe("完全权限：先允许这一条，成功后只切这条的会话", () => {
  const setup = async (handlers: { submit?: (input: unknown) => Promise<unknown>; setMode?: (input: { sessionId: string; mode: string }) => Promise<unknown> }, count = 2) => {
    detail = waitingDetail();
    const calls: string[] = [];
    setupBridge({
      "approvals.listPending": async () => [approval("r1", 1), ...(count > 1 ? [approval("r2", 2)] : [])],
      "approvals.submit": async (input: unknown) => { calls.push("submit"); return handlers.submit ? handlers.submit(input) : { ok: true }; },
      "sessions.setPermissionMode": async (input: { sessionId: string; mode: string }) => { calls.push(`mode:${input.sessionId}:${input.mode}`); return handlers.setMode ? handlers.setMode(input) : { ok: true, mode: input.mode }; },
    });
    const hook = renderHook(() => useApprovalQueue("spc_1", COORD_TAB));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(count));
    return { ...hook, calls };
  };

  it("先批后切：先 submit(once)，成功后 setPermissionMode(full-access)，用的是这条的 sessionId", async () => {
    const submit = vi.fn(async () => ({ ok: true }));
    const { result, calls } = await setup({ submit });
    await act(async () => { await result.current.decide(result.current.items[0]!, "approve-full-access"); });
    expect(submit).toHaveBeenCalledWith({ requestId: "r1", decision: "once" });
    expect(calls).toEqual(["submit", "mode:ses_a:full-access"]);
    expect(result.current.items.map((entry) => entry.key)).toEqual(["r2"]);
  });

  it("允许没成功：不切权限，文案和普通失败一样，这一条保留", async () => {
    const { result, calls } = await setup({ submit: async () => ({ ok: false, reason: "expired" }) });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await act(async () => {
      await expect(result.current.decide(result.current.items[0]!, "approve-full-access")).rejects.toThrow("没有处理成功，请稍后再试。");
    });
    expect(calls).toEqual(["submit"]);
    expect(result.current.items).toHaveLength(2);
  });

  it.each([
    ["返回 ok:false", async () => ({ ok: false, error: "会话被占用" })],
    ["抛错", async () => { throw new Error("socket hang up"); }],
  ])("允许成功但切换%s：抛「已允许这一次，切换完全权限没有成功」，这一条已移出队列", async (_name, setMode) => {
    const { result } = await setup({ setMode });
    await act(async () => {
      await expect(result.current.decide(result.current.items[0]!, "approve-full-access")).rejects.toThrow("已允许这一次，切换完全权限没有成功");
    });
    expect(result.current.items.map((entry) => entry.key)).toEqual(["r2"]);
  });

  it("approve 和 reject 不碰权限", async () => {
    const { result, calls } = await setup({});
    await act(async () => { await result.current.decide(result.current.items[0]!, "approve"); });
    await act(async () => { await result.current.decide(result.current.items[0]!, "reject"); });
    expect(calls).toEqual(["submit", "submit"]);
  });
});

describe("decide 失败的提示文案", () => {
  const setup = async (submit: () => Promise<unknown>) => {
    detail = waitingDetail();
    setupBridge({ "approvals.listPending": async () => [approval("r1", 1, "host_x")], "approvals.submit": submit });
    const hook = renderHook(() => useApprovalQueue("spc_1", COORD_TAB));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    return hook;
  };

  it("后端没接受（ok:false）：抛「没有处理成功，请稍后再试。」并保留这条", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result } = await setup(async () => ({ ok: false, reason: "expired" }));
    await act(async () => {
      await expect(result.current.decide(result.current.items[0]!, "approve")).rejects.toThrow("没有处理成功，请稍后再试。");
    });
    expect(result.current.items).toHaveLength(1);
  });

  it("调用本身抛错：同样的文案，不泄露底层错误；保留这条", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { result } = await setup(async () => { throw new Error("socket hang up"); });
    await act(async () => {
      await expect(result.current.decide(result.current.items[0]!, "reject")).rejects.toThrow("没有处理成功，请稍后再试。");
    });
    expect(result.current.items).toHaveLength(1);
  });

  it("带 hostId 的审批把 hostId 一起交上去；成功后从队列移除", async () => {
    const submit = vi.fn(async () => ({ ok: true }));
    const { result } = await setup(submit);
    await act(async () => { await result.current.decide(result.current.items[0]!, "reject"); });
    expect(submit).toHaveBeenCalledWith({ requestId: "r1", hostId: "host_x", decision: "deny" });
    expect(result.current.items).toEqual([]);
  });

  it("读取某个会话的待处理失败：该会话当作没有，不影响其他", async () => {
    detail = { ...waitingDetail(), coordinator: { sessionId: "ses_coord", model: null, status: "awaiting-decision" } } as unknown as SpaceDetail;
    setupBridge({
      "approvals.listPending": async ({ sessionId }: { sessionId?: string } = {}) => {
        if (sessionId === "ses_coord") throw new Error("读不出来");
        return [approval("r_a", 1)];
      },
    });
    const { result } = renderHook(() => useApprovalQueue("spc_1", "a"));
    await waitFor(() => expect(result.current.items.map((i) => i.key)).toEqual(["r_a"]));
  });
});
