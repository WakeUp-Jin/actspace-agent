import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PendingApprovalInfo, SpaceDetail, SpaceMemberView } from "@actspace/shared";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalTray } from "../components/space/dock/ApprovalTray";
import { useApprovalQueue, type ApprovalItem } from "../components/space/dock/use-approval-queue";
import { clearPermissionReceipts, effectivePermissionOf, isDefaultServerMember, memberSessionKey, recordPermissionReceipt, sessionGrantOf, settlePermission, useEffectivePermission } from "../components/space/model/remote-member";
import { tabInfo } from "../components/space/model/space-selectors";
import type { SpaceModel } from "../components/space/model/space-store";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { MembersSection } from "../components/space/settings/MembersSection";
import { MOCK_REMOTE_IDS, MOCK_SPACE_IDS } from "../mock/space-fixture";
import { setupBridge } from "./helpers/bridge";
import { makeMember, makeModel, makeSpaceQueue } from "./space-panel-fixtures";

const queue = makeSpaceQueue();

// 界面四处（V2-04 第 2.7、3、6.4 节）：按地址打开成员面板、首次调用前的空面板和「连不上」、
// 远程成员托盘的「本会话都允许」和「完全权限」（按收据显示生效权限）、「当 Agent」只在服务器的默认 Agent 成员上。

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, scopes: [] as string[] }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn() }),
}));
// 会话投影按 sessionId 挂：这里只记下「用哪个会话编号打开」，不真的读会话。
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ sessionId }: { sessionId: string }) => { h.scopes.push(sessionId); return <div data-scope={sessionId} />; },
}));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()),
  useSideChatRuntime: () => ({ queue }),
}));

const REMOTE = MOCK_SPACE_IDS.remote;
const memberOf = (detail: SpaceDetail, agentId: string): SpaceMemberView => {
  const found = detail.members.find((item) => item.agentId === agentId);
  if (!found) throw new Error(`no member ${agentId}`);
  return found;
};

async function remoteDetail(overrides: Parameters<typeof setupBridge>[0] = {}): Promise<SpaceDetail> {
  const handle = setupBridge(overrides, "space");
  const result = await handle.bridge.spaces.get(REMOTE);
  if (!result.ok || !result.value) throw new Error("no remote space");
  h.model = makeModel({ detail: result.value });
  return result.value;
}

beforeEach(() => { h.scopes.length = 0; clearPermissionReceipts(); });
afterEach(() => cleanup());

describe("1. 按地址打开成员面板", () => {
  it("远程成员：会话编号是「发往哪个服务 + 对方那条会话」的编码，不是本机会话号", async () => {
    const detail = await remoteDetail();
    const ev2 = memberOf(detail, MOCK_REMOTE_IDS.ev2);
    expect(ev2.sessionId).toBe("");
    expect(ev2.address?.sessionId).toBeTruthy();
    const expected = encodeSessionLocator({ hostId: "ev2", sessionId: ev2.address!.sessionId! });
    expect(memberSessionKey(ev2)).toBe(expected);
    expect(tabInfo(detail, ev2.agentId)?.sessionId).toBe(expected);

    render(<SpaceSessionView spaceId={REMOTE} tabKey={ev2.agentId} />);
    await waitFor(() => expect(document.querySelector("[data-scope]")).not.toBeNull());
    expect(h.scopes).toEqual([expected]);
  });

  it("同一台服务器上的两个实例各有各的地址；本机成员仍按本机会话号", () => {
    expect(memberSessionKey(makeMember("fe"))).toBe("ses_fe");
    const base = { location: "server" as const, sessionId: "" };
    expect(memberSessionKey({ ...base, address: { hostId: "ev2", agentId: "agt_main", sessionId: "s1" } })).not.toBe(memberSessionKey({ ...base, address: { hostId: "ev", agentId: "agt_main", sessionId: "s1" } }));
  });
});

describe("2. 第一次调用之前的空面板", () => {
  it("没有会话：只有成员资料，没有对话、没有输入框，不为它挂会话", async () => {
    const create = vi.fn(async () => { throw new Error("不能为打开面板建会话"); });
    const detail = await remoteDetail({ "sessions.create": create });
    const review = memberOf(detail, MOCK_REMOTE_IDS.ev2Inspect);
    expect(review.address?.sessionId).toBeUndefined();
    expect(memberSessionKey(review)).toBeNull();

    const { container } = render(<SpaceSessionView spaceId={REMOTE} tabKey={review.agentId} />);
    expect(container.querySelector("[data-member-empty]")).not.toBeNull();
    expect(await screen.findByRole("heading", { name: /巡检/ })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(h.scopes).toEqual([]);
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByText(/还没有交给/)).toBeNull();
  });

  it("已经给它发过文件（库里有它交付的东西）也一样：没有对话过程", async () => {
    const detail = await remoteDetail();
    const review = memberOf(detail, MOCK_REMOTE_IDS.ev2Inspect);
    h.model = makeModel({
      detail,
      library: { status: "ready", value: [{ path: "/work/a.md", name: "a.md", deliveredAt: new Date().toISOString(), deliveredBy: { role: "member", agentId: review.agentId, name: review.name, removed: false }, sessionId: "", exists: true }] } as unknown as SpaceModel["library"],
    });
    const { container } = render(<SpaceSessionView spaceId={REMOTE} tabKey={review.agentId} />);
    await act(async () => {});
    expect(container.querySelector("[data-member-empty]")).not.toBeNull();
    expect(h.scopes).toEqual([]);
  });

  it("连不上：头部写「连不上」，不再写「还没有交给…」", async () => {
    const detail = await remoteDetail();
    const review = memberOf(detail, MOCK_REMOTE_IDS.ev2Inspect);
    const offline: SpaceMemberView = { ...review, remote: { connection: "offline", pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version: 1, stale: true } };
    h.model = makeModel({ detail: { ...detail, members: detail.members.map((item) => (item.agentId === review.agentId ? offline : item)) } });
    render(<SpaceSessionView spaceId={REMOTE} tabKey={review.agentId} />);
    expect(await screen.findByText("连不上")).toBeInTheDocument();
    expect(screen.queryByText(/还没有交给/)).toBeNull();
  });
});

describe("2b. 先发过资料的成员（地址已有会话，调用版本还是 0）", () => {
  const remoteAt = (version: number) => ({ connection: "online" as const, pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version, stale: false });
  const address = { hostId: "ev2", agentId: "agt_main", sessionId: "s1" };

  it("memberSessionKey：版本 0 只显示资料；首次调用后（版本>0）、版本未知、本机成员照常按会话打开", () => {
    const base = { location: "server" as const, sessionId: "", address };
    expect(memberSessionKey({ ...base, remote: remoteAt(0) })).toBeNull();
    expect(memberSessionKey({ ...base, remote: remoteAt(1) })).toBe(encodeSessionLocator({ hostId: "ev2", sessionId: "s1" }));
    expect(memberSessionKey(base)).toBe(encodeSessionLocator({ hostId: "ev2", sessionId: "s1" }));
    expect(memberSessionKey({ location: "local", sessionId: "ses_fe", address, remote: remoteAt(0) })).toBe("ses_fe");
  });

  it("刷新重开仍是空面板，不挂会话；首次调用后同一个地址才打开过程", async () => {
    const detail = await remoteDetail();
    const ev2 = memberOf(detail, MOCK_REMOTE_IDS.ev2);
    const asVersion = (version: number): SpaceModel => makeModel({
      detail: { ...detail, members: detail.members.map((item) => (item.agentId === ev2.agentId ? { ...item, remote: remoteAt(version) } : item)) },
    });
    h.model = asVersion(0);
    const first = render(<SpaceSessionView spaceId={REMOTE} tabKey={ev2.agentId} />);
    expect(first.container.querySelector("[data-member-empty]")).not.toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(h.scopes).toEqual([]);
    first.unmount();
    // 刷新：重新读到的仍是版本 0。
    const reloaded = render(<SpaceSessionView spaceId={REMOTE} tabKey={ev2.agentId} />);
    expect(reloaded.container.querySelector("[data-member-empty]")).not.toBeNull();
    expect(h.scopes).toEqual([]);
    // 首次调用：版本变大，复用同一个地址（不新建会话）。
    h.model = asVersion(1);
    reloaded.unmount();
    const opened = render(<SpaceSessionView spaceId={REMOTE} tabKey={ev2.agentId} />);
    await waitFor(() => expect(h.scopes).toEqual([encodeSessionLocator({ hostId: "ev2", sessionId: ev2.address!.sessionId! })]));
    expect(opened.container.querySelector("[data-member-empty]")).toBeNull();
  });
});

describe("3. 远程成员的审批托盘", () => {
  const binding = { pairingId: "p", ownerHostId: "o", spaceId: "s", memberId: "m1", hostId: "ev2", agentId: "agt_main" };
  const suggestion = { suggestionId: "sg1", lifetime: "session", action: "process.execute", access: "execute", selector: { kind: "command_prefix", prefix: ["rm"], cwdRoot: "/" }, audience: { pluginId: "x", permissionDomain: "p", policyVersion: 1 }, label: "rm" } as const;
  const approval = (extra: Partial<PendingApprovalInfo> = {}): PendingApprovalInfo =>
    ({ requestId: "r1", toolName: "bash", summary: "删除目录", reason: "", command: "rm -rf x", createdAt: 1, expiresAt: 9e12, ...extra }) as PendingApprovalInfo;
  const item = (extra: Partial<ApprovalItem> = {}, appr: PendingApprovalInfo = approval()): ApprovalItem =>
    ({ key: appr.requestId, tabKey: "agt_a", agentName: "EV2", avatar: 1, local: false, sessionId: "host:x", approval: appr, ...extra });

  it("请求带着可复用的建议才有「本会话都允许」；本机成员没有；两种成员都有「完全权限」", () => {
    const { rerender } = render(<ApprovalTray items={[item({ remote: binding }, approval({ grantSuggestions: [suggestion] }))]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByRole("button", { name: "本会话都允许" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "完全权限" })).toBeInTheDocument();
    rerender(<ApprovalTray items={[item({ remote: binding })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "本会话都允许" })).toBeNull();
    expect(screen.getByRole("button", { name: "完全权限" })).toBeInTheDocument();
    rerender(<ApprovalTray items={[item({}, approval({ grantSuggestions: [suggestion] }))]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "本会话都允许" })).toBeNull();
  });

  it("借手审批（协调者没有成员绑定）：托盘卡显示执行服务、实际工具和脱敏后的命令，可允许一次或拒绝，没有「本会话都允许」", async () => {
    const onDecide = vi.fn();
    const hand = item({ tabKey: "coord", agentName: "协调 Agent" }, approval({
      toolName: "remote_hand", command: "deploy --token ***", hostId: "ev2",
      origin: { serverId: "ev2", serverName: "EV2", tool: "bash" },
    }));
    render(<ApprovalTray items={[hand]} onView={vi.fn()} onDecide={onDecide} />);
    const pill = document.querySelector("[data-server-tag]");
    expect(pill).toHaveTextContent("EV2 · bash");
    expect(screen.getByText("deploy --token ***")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本会话都允许" })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "允许" }));
    expect(onDecide).toHaveBeenLastCalledWith(expect.objectContaining({ key: "r1" }), "approve");
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onDecide).toHaveBeenLastCalledWith(expect.objectContaining({ key: "r1" }), "reject");
  });

  it("没有可用目标时仍显示审批的资源摘要和理由；有目标时目标在前，摘要不重复", () => {
    const hand = (preview: unknown, extra: Partial<PendingApprovalInfo> = {}) => item({ tabKey: "coord", agentName: "协调 Agent" }, approval({
      toolName: "remote_hand", command: undefined, summary: "写入 /srv/app/G4-[REDACTED].txt", reason: "需要保存检查结果", hostId: "ev2",
      origin: { serverId: "ev2", serverName: "EV2", tool: "write_file" },
      recovery: { agentRunId: "run", toolCallId: "call", preview } as never, ...extra,
    }));
    // 恢复出来的写入预览没带路径：摘要和理由都要看得见，来源也在。
    const view = render(<ApprovalTray items={[hand({ kind: "write", filePath: "", displayText: "", status: "pending" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-target]")).toBeNull();
    expect(screen.getByText("想写文件")).toBeInTheDocument();
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("写入 /srv/app/G4-[REDACTED].txt 需要保存检查结果");
    expect(document.querySelector("[data-server-tag]")).toHaveTextContent("EV2 · write_file");
    // 读取同样；有目标时目标是对象，摘要不再重复，理由仍在。
    view.rerender(<ApprovalTray items={[hand({ kind: "read", filePath: "", displayText: "" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("写入 /srv/app/G4-[REDACTED].txt");
    view.rerender(<ApprovalTray items={[hand({ kind: "write", filePath: "/srv/app/a.txt", displayText: "", status: "pending" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-target]")).toHaveTextContent("/srv/app/a.txt");
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("需要保存检查结果");
    expect(document.querySelector("[data-tray-reason]")).not.toHaveTextContent("G4-[REDACTED]");
  });

  it("目录审批显示目录；目录没有可用路径和通用审批都保留资源摘要和理由", () => {
    const hand = (preview: unknown) => item({ tabKey: "coord", agentName: "协调 Agent" }, approval({
      toolName: "remote_hand", command: undefined, summary: "列出 /srv/app", reason: "确认目录结构", hostId: "ev2",
      origin: { serverId: "ev2", serverName: "EV2", tool: "list_directory" },
      recovery: { agentRunId: "run", toolCallId: "call", preview } as never,
    }));
    const view = render(<ApprovalTray items={[hand({ kind: "directory_list", path: "/srv/app", displayText: "" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-target]")).toHaveTextContent("/srv/app");
    expect(document.querySelector("[data-tray-target] [data-approval-tail]")).toHaveAttribute("title", "/srv/app");
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("确认目录结构");
    view.rerender(<ApprovalTray items={[hand({ kind: "directory_list", path: "", displayText: "" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-target]")).toBeNull();
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("列出 /srv/app 确认目录结构");
    view.rerender(<ApprovalTray items={[hand({ kind: "generic", title: "EV2 · custom", content: "" })]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText(/有一个操作等你决定/)).toBeInTheDocument();
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("列出 /srv/app 确认目录结构");
    expect(document.querySelector("[data-server-tag]")).toHaveTextContent("EV2 · list_directory");
  });

  it("本机审批不带来源标签", () => {
    render(<ApprovalTray items={[item()]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-server-tag]")).toBeNull();
  });

  it("点「本会话都允许」交给 onDecide(approve-session)", async () => {
    const onDecide = vi.fn();
    render(<ApprovalTray items={[item({ remote: binding }, approval({ grantSuggestions: [suggestion] }))]} onView={vi.fn()} onDecide={onDecide} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "本会话都允许" }));
    expect(onDecide).toHaveBeenCalledWith(expect.objectContaining({ key: "r1" }), "approve-session");
  });

  it("sessionGrantOf：只认会话期的建议，优先精确的那条", () => {
    expect(sessionGrantOf(approval())).toBeUndefined();
    const exact = { ...suggestion, suggestionId: "ex", selector: { kind: "exact", canonicalPath: "/a" } } as const;
    expect(sessionGrantOf(approval({ grantSuggestions: [suggestion, exact] }))?.suggestionId).toBe("ex");
  });

  it("决定带着 hostId 发给对方的服务；「完全权限」按收据显示实际生效的权限，旧版本不覆盖新版本", async () => {
    const detail = await remoteDetail();
    const ev2 = memberOf(detail, MOCK_REMOTE_IDS.ev2);
    const calls: unknown[] = [];
    const handle = setupBridge({
      "approvals.submit": async (input: unknown) => {
        calls.push(input);
        const full = (input as { decision: string }).decision === "full-access";
        return { ok: true, receipt: { binding: ev2.binding, sessionId: "s", requestId: "mock-remote-approval-1", approvalId: "mock-remote-approval-1", callId: "c", decision: (input as { decision: string }).decision, permissionMode: full ? "default" : "auto-review", version: full ? 3 : 1 } };
      },
    }, "space");
    const refreshed = await handle.bridge.spaces.get(REMOTE);
    if (!refreshed.ok || !refreshed.value) throw new Error("no space");
    h.model = makeModel({ detail: refreshed.value });
    const queue = renderHook(() => useApprovalQueue(REMOTE, "agt_other"));
    await waitFor(() => expect(queue.result.current.items.length).toBe(1));
    const waiting = queue.result.current.items[0];
    expect(waiting?.remote?.memberId).toBe(ev2.binding?.memberId);
    const effective = renderHook(() => useEffectivePermission(ev2));

    await act(async () => { await queue.result.current.decide(waiting!, "approve-full-access"); });
    expect(calls).toEqual([{ requestId: "mock-remote-approval-1", hostId: "ev2", decision: "full-access" }]);
    // 要的是完全权限，对方按连接上限收紧成「自动」：界面显示收据里的值，不是自己猜的。
    expect(effective.result.current).toEqual({ mode: "default", version: 3 });

    // 迟到的旧版本（或服务说已过期）不覆盖新值。
    act(() => { recordPermissionReceipt(ev2.binding!, { permissionMode: "auto-review", version: 1 }); });
    act(() => { recordPermissionReceipt(ev2.binding!, { permissionMode: "full-access", version: 9, stale: true }); });
    expect(effective.result.current).toEqual({ mode: "default", version: 3 });
  });

  it("settlePermission 和 effectivePermissionOf：同版本重复、过期、较旧都保持现状，更新的才覆盖", () => {
    const cur = { mode: "default" as const, version: 3 };
    expect(settlePermission(cur, { permissionMode: "full-access", version: 3 })).toBe(cur);
    expect(settlePermission(cur, { permissionMode: "full-access", version: 2 })).toBe(cur);
    expect(settlePermission(cur, { permissionMode: "full-access", version: 8, stale: true })).toBe(cur);
    expect(settlePermission(cur, { permissionMode: "full-access", version: 4 })).toEqual({ mode: "full-access", version: 4 });
    expect(settlePermission(undefined, { permissionMode: "auto-review", version: 0 })).toEqual({ mode: "auto-review", version: 0 });
    const member = { location: "server" as const, permissionMode: "auto-review" as const, permissionVersion: 5 };
    expect(effectivePermissionOf(member, { mode: "default", version: 3 })).toEqual({ mode: "auto-review", version: 5 });
    expect(effectivePermissionOf(member, { mode: "default", version: 6 })).toEqual({ mode: "default", version: 6 });
    expect(effectivePermissionOf({ location: "local" }, undefined)).toBeUndefined();
  });

  it("本会话都允许、允许一次、拒绝：提交的入参各自带着 hostId、决定和（本会话）建议编号", async () => {
    const detail = await remoteDetail();
    const ev2 = memberOf(detail, MOCK_REMOTE_IDS.ev2);
    const calls: unknown[] = [];
    const handle = setupBridge({ "approvals.submit": async (input: unknown) => { calls.push(input); return { ok: true }; } }, "space");
    const refreshed = await handle.bridge.spaces.get(REMOTE);
    if (!refreshed.ok || !refreshed.value) throw new Error("no space");
    h.model = makeModel({ detail: refreshed.value });
    const queue = renderHook(() => useApprovalQueue(REMOTE, "agt_other"));
    await waitFor(() => expect(queue.result.current.items.length).toBe(1));
    const waiting = queue.result.current.items[0]!;
    expect(sessionGrantOf(waiting.approval)?.suggestionId).toBe("sug-rm-build");
    for (const decision of ["approve-session", "approve", "reject"] as const) {
      await act(async () => { await queue.result.current.decide(waiting, decision); });
    }
    const base = { requestId: "mock-remote-approval-1", hostId: ev2.binding!.hostId };
    expect(calls).toEqual([
      { ...base, decision: "session", suggestionId: "sug-rm-build" },
      { ...base, decision: "once" },
      { ...base, decision: "deny" },
    ]);
  });

  it("没有可复用建议时「本会话都允许」不会被当成允许一次发出去", async () => {
    const detail = await remoteDetail();
    const ev2 = memberOf(detail, MOCK_REMOTE_IDS.ev2);
    const submit = vi.fn(async () => ({ ok: true }));
    const handle = setupBridge({ "approvals.submit": submit }, "space");
    const refreshed = await handle.bridge.spaces.get(REMOTE);
    if (!refreshed.ok || !refreshed.value) throw new Error("no space");
    h.model = makeModel({ detail: refreshed.value });
    const queue = renderHook(() => useApprovalQueue(REMOTE, "agt_other"));
    await waitFor(() => expect(queue.result.current.items.length).toBe(1));
    const bare = { ...queue.result.current.items[0]!, approval: approval({ requestId: "r-bare" }) };
    await expect(queue.result.current.decide(bare, "approve-session")).rejects.toThrow();
    expect(submit).not.toHaveBeenCalled();
    expect(ev2.binding).toBeDefined();
  });
});

describe("4. 「当 Agent」开关只在服务器的默认 Agent 成员上", () => {
  it("两个实例在场：默认 Agent 有开关，别的实例没有，都有「移出」", async () => {
    const detail = await remoteDetail();
    render(<MembersSection detail={detail} />);
    expect(await screen.findByRole("switch", { name: "EV2 当 Agent" })).toBeInTheDocument();
    // EV 是手：头部写「手」，开关也是关的（角色和开关对得上）。
    expect(screen.getByRole("switch", { name: "EV 当 Agent" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "EV2 当 Agent" })).toBeChecked();
    expect(screen.queryByRole("switch", { name: /巡检 Agent 当 Agent/ })).toBeNull();
    const row = document.querySelector(`[data-server-member="${MOCK_REMOTE_IDS.ev2Inspect}"]`) as HTMLElement;
    expect(within(row).getByRole("button", { name: /移出/ })).toBeInTheDocument();
  });

  it("isDefaultServerMember 按目标实例编号认，不按显示编号认", () => {
    expect(isDefaultServerMember({ location: "server", address: { hostId: "h", agentId: "agt_main" } })).toBe(true);
    expect(isDefaultServerMember({ location: "server", address: { hostId: "h", agentId: "agt_inspect" } })).toBe(false);
    expect(isDefaultServerMember({ location: "server" })).toBe(false);
    expect(isDefaultServerMember({ location: "local", address: { hostId: "h", agentId: "agt_main" } })).toBe(false);
  });
});
