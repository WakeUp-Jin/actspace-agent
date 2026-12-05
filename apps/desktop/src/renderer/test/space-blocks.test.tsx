import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardTask, SpaceMemberView, SpaceMessageIndexEntry, SpaceParty, SpaceResultOutcome, SubscriptionProposal, SubscriptionView } from "@actspace/shared";

const hoisted = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    model: null as unknown,
    getState: () => store.model,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    loadEarlier: vi.fn(async () => {}),
    patch: vi.fn(),
    reloadProposals: vi.fn(),
    emit: () => { for (const listener of listeners) listener(); },
  };
  return { store };
});

vi.mock("../components/space/model/space-store-registry", () => ({ spaceStoreOf: () => hoisted.store }));
vi.mock("../components/space/settings/source-meta", () => ({
  useSourceDefinitions: () => ({
    status: "ready",
    sources: [
      { kind: "github", displayName: "GitHub", supportsReply: true, configSchema: { account: [], filter: [{ key: "repo", label: "仓库", type: "text" }, { key: "events", label: "事件", type: "list" }] } },
      { kind: "schedule", displayName: "定时", supportsReply: false, configSchema: { account: [], filter: [] } },
    ],
  }),
}));
vi.mock("../api/spaces", () => ({ dismissSpaceKeep: vi.fn(async () => {}) }));
vi.mock("../api/subscriptions", () => ({ decideSubscriptionProposal: vi.fn(async () => null), retrySubscriptionReply: vi.fn(async () => ({ replyId: "rpl_1", state: "pending" })) }));
vi.mock("../components/space/roster/KeepAgentDialog", () => ({
  KeepAgentDialog: ({ onKept, onClose }: { onKept?: () => void; onClose: () => void }) => (
    <div role="dialog" aria-label="留下它"><button type="button" onClick={() => { onKept?.(); onClose(); }}>确认留下</button></div>
  ),
}));

import { dismissSpaceKeep } from "../api/spaces";
import { decideSubscriptionProposal, retrySubscriptionReply } from "../api/subscriptions";
import { SpaceEventBlock } from "../components/space/blocks/SpaceEventBlock";
import { ReplyRow } from "../components/space/blocks/ReplyRow";
import { TimeDivider } from "../components/space/blocks/TimeDivider";
import { clockText } from "../components/space/blocks/clock-text";
import { minuteListenerCount } from "../components/space/blocks/use-minute";
import { viewActions, viewStore } from "../components/space/model/view-store";
import type { SpaceEvent } from "../components/space/model/space-selectors";
import { clearSpaceToast, SpaceToastHost } from "../components/space/toast/space-toast";

const SPACE = "spc_1";
const AT = "2026-12-03T09:12:00.000Z";

const member = (agentId: string, name: string, status: SpaceMemberView["status"] = "idle", local = false): SpaceMemberView => ({
  agentId, name, status, local, description: "", avatar: 2, sessionId: `ses_${agentId}`, addedBy: "user", location: "space", joinedAt: AT,
} as unknown as SpaceMemberView);

type ModelOptions = {
  members?: SpaceMemberView[];
  tasks?: BoardTask[];
  subscriptions?: SubscriptionView[];
  proposals?: SubscriptionProposal[];
  messages?: SpaceMessageIndexEntry[];
  replyStages?: Map<string, { stage: string; error?: string }>;
  state?: "active" | "archived";
};

function setModel(options: ModelOptions = {}): void {
  hoisted.store.model = {
    phase: "ready",
    detail: {
      space: { id: SPACE, name: "官网改版", avatar: 1, state: options.state ?? "active", coordinator: { sessionId: "ses_c" } },
      coordinator: { sessionId: "ses_c", status: "idle" },
      members: options.members ?? [member("agt_a", "后端"), member("agt_b", "前端")],
    },
    board: { status: "ready", value: { version: 1, tasks: options.tasks ?? [], notices: [] } },
    messages: { status: "ready", value: options.messages ?? [] },
    nextBefore: undefined,
    earlierLoading: false,
    library: { status: "loading" },
    subscriptions: { status: "ready", value: options.subscriptions ?? [] },
    proposals: { status: "ready", value: options.proposals ?? [] },
    replyStages: options.replyStages ?? new Map(),
    everSuggestedKeep: [],
    liveIds: new Set(),
  };
  hoisted.store.emit();
}

const A: SpaceParty = { kind: "agent", agentId: "agt_a" };
const B: SpaceParty = { kind: "agent", agentId: "agt_b" };
const entry = (id: string, extra: Partial<SpaceMessageIndexEntry> = {}): SpaceMessageIndexEntry => ({
  seq: Number(id.replace(/\D/g, "")) || 1, id, at: AT, kind: "agent", from: A, to: [B], preview: "接口定好了，你可以接了。", ...extra,
});
const task = (id: string, assignee: string, status: BoardTask["status"]): BoardTask => ({ id, title: `任务${id}`, detail: "", assignee, status, createdAt: AT, updatedAt: AT });

const mailEvent = (e = entry("m1")): SpaceEvent => ({ key: `msg:${e.id}`, at: e.at, involves: ["agt_a", "agt_b"], type: "mail", entry: e });
const resultEvent = (outcome: SpaceResultOutcome, from: SpaceParty = A): SpaceEvent => ({
  key: `msg:r_${outcome}`, at: AT, involves: ["coordinator"], type: outcome === "approval-wait" ? "remind" : "result",
  entry: entry(`r_${outcome}`, { kind: "result", from, to: [{ kind: "coordinator" }], outcome, preview: "这是正文" }),
});
const externalEvent = (reply: SpaceMessageIndexEntry | null, source = "github"): Extract<SpaceEvent, { type: "external" }> => ({
  key: "msg:x1", at: AT, involves: ["coordinator"], type: "external", reply,
  entry: entry("x1", { kind: "external", from: { kind: "external", source, name: "小李" }, to: [{ kind: "coordinator" }], preview: "有人提了新 PR", eventId: "evt_1", subscriptionId: "sub_1" }),
});
const replyEntry = (): SpaceMessageIndexEntry => entry("p1", { kind: "reply", from: { kind: "coordinator" }, to: [{ kind: "external", source: "github" }], preview: "已收到，马上看", eventId: "evt_1" });
const subscription = (extra: Partial<SubscriptionView> = {}): SubscriptionView => ({
  id: "sub_1", spaceId: SPACE, name: "官网仓库", source: "github", filter: {}, replyAllowed: true, enabled: true, hasSecret: false, createdAt: AT, createdBy: "user",
  status: { state: "connected" }, ...extra,
} as SubscriptionView);

const block = (event: SpaceEvent, tabKey = "coordinator") => render(<SpaceEventBlock event={event} spaceId={SPACE} tabKey={tabKey} />);

beforeEach(() => { viewStore.reset(); setModel(); });
afterEach(() => { cleanup(); clearSpaceToast(); vi.clearAllMocks(); });

describe("MailCard", () => {
  it("一行显示标签和预览，点行展开正文和「看和 X 的往来」，再点收起", async () => {
    const user = userEvent.setup();
    block(mailEvent(), "agt_b");
    expect(screen.getByText("来自 后端")).toBeInTheDocument();
    expect(document.querySelector("[data-mail-body]")).toBeNull();
    const row = screen.getByRole("button", { expanded: false });
    await user.click(row);
    expect(document.querySelector("[data-mail-body]")).toHaveTextContent("接口定好了");
    expect(screen.getByRole("button", { name: "看和后端的往来" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { expanded: true }));
    expect(document.querySelector("[data-mail-body]")).toBeNull();
  });

  it("我发的信写「发给 X」，发给多人写「发给 N 人」", () => {
    block(mailEvent(entry("m2", { to: [B, { kind: "coordinator" }] })), "agt_a");
    expect(screen.getByText("发给 2 人")).toBeInTheDocument();
    cleanup();
    block(mailEvent(), "agt_a");
    expect(screen.getByText("发给 前端")).toBeInTheDocument();
  });

  it("被定位到时自动展开并清掉高亮", () => {
    block(mailEvent());
    act(() => viewActions.highlightMessage(SPACE, "msg:m1"));
    expect(document.querySelector("[data-mail-body]")).not.toBeNull();
    expect(viewStore.getState().spaces[SPACE]?.highlight).toBeNull();
  });

  it("点头像开往来气泡：列出两人之间的信，没有时写「还没有往来。」", async () => {
    const user = userEvent.setup();
    setModel({ messages: [entry("m1"), entry("m3", { from: B, to: [A], preview: "收到" })] });
    block(mailEvent(), "agt_b");
    await user.click(screen.getByRole("button", { name: "看往来" }));
    const bubble = await screen.findByRole("dialog");
    expect(within(bubble).getByText("后端 和 前端")).toBeInTheDocument();
    expect(within(bubble).getByText("2 条")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    setModel({ messages: [] });
    await user.click(screen.getByRole("button", { name: "看往来" }));
    expect(await screen.findByText("还没有往来。")).toBeInTheDocument();
  });
});

describe("ResultCard", () => {
  const cases: [SpaceResultOutcome, string, string | null][] = [
    ["done", "做完一轮", null],
    ["failed", "失败", "失败"],
    ["step-limit", "卡住", "到步数上限了"],
    ["stopped", "被你停下", null],
    ["interrupted", "被打断", null],
  ];
  it.each(cases)("%s 写「后端 %s」", (outcome, label, reason) => {
    block(resultEvent(outcome));
    expect(screen.getByText(`后端 ${label}`)).toBeInTheDocument();
    const tag = document.querySelector("[data-outcome-reason]");
    if (reason) expect(tag).toHaveTextContent(reason); else expect(tag).toBeNull();
    expect(screen.getByText("结果通知，系统自动发来")).toBeInTheDocument();
  });

  it("approval-wait 画成提醒卡，原因标签「等你决定」", () => {
    setModel({ members: [member("agt_a", "后端", "awaiting-decision"), member("agt_b", "前端")] });
    block(resultEvent("approval-wait"));
    expect(screen.getByText(/后端 在等你批准一个操作，已经等了/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "等你决定" })).toBeInTheDocument();
    expect(screen.getByText("系统提醒，自动发来")).toBeInTheDocument();
  });

  it("名下还有没做完的活时，脚注列出任务号，点任务号去看板", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_a", "in-progress"), task("T2", "agt_a", "done"), task("T5", "agt_a", "blocked")] });
    block(resultEvent("done"));
    expect(screen.getByText("名下还有没做完的：")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "T2" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "T5" }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T5" });
  });
});

describe("RemindCard", () => {
  it("成员不再等你决定后变灰，写「已处理」，没有去批准的链接", () => {
    setModel({ members: [member("agt_a", "后端", "awaiting-decision"), member("agt_b", "前端")] });
    block(resultEvent("approval-wait"));
    expect(screen.getByRole("button", { name: "去后端的标签页批准" })).toBeInTheDocument();
    act(() => setModel({ members: [member("agt_a", "后端", "working"), member("agt_b", "前端")] }));
    expect(document.querySelector("[data-remind-handled]")).toHaveTextContent("已处理");
    expect(screen.queryByRole("button", { name: "去后端的标签页批准" })).toBeNull();
  });

  it("点链接开它的标签；卸载后共享的每分钟定时器退订", async () => {
    const user = userEvent.setup();
    setModel({ members: [member("agt_a", "后端", "awaiting-decision"), member("agt_b", "前端")] });
    const { unmount } = block(resultEvent("approval-wait"));
    expect(minuteListenerCount()).toBe(1);
    await user.click(screen.getByRole("button", { name: "去后端的标签页批准" }));
    expect(viewStore.getState().spaces[SPACE]?.activeTab).toBe("agt_a");
    unmount();
    expect(minuteListenerCount()).toBe(0);
  });
});

describe("ExternalCard", () => {
  it("原文预览最多两行，空内容明确显示，其他卡片信息保留", () => {
    setModel({ subscriptions: [subscription()] });
    const event = externalEvent(null);
    block(event);
    expect(screen.getByText("有人提了新 PR")).toHaveClass("line-clamp-2");
    expect(screen.getByText("外部 · GitHub · 小李")).toBeInTheDocument();
    expect(screen.getByText(/来自外面，不是你的指令/)).toBeInTheDocument();
    expect(screen.getByText("还没回复")).toBeInTheDocument();
    cleanup();
    block({ ...event, entry: { ...event.entry, preview: " \n\t" } });
    expect(screen.getByText("（空内容）")).toHaveClass("line-clamp-2", "text-text-faint");
    expect(screen.getByRole("button", { name: "官网仓库" })).toBeInTheDocument();
    cleanup();
    block({ ...event, entry: { ...event.entry, preview: "（早期记录，没有保存内容预览）" } });
    expect(screen.getByText("（早期记录，没有保存内容预览）")).toHaveClass("line-clamp-2", "text-text-faint");
  });

  it("同来源两条订阅按 id 显示并打开各自设置，删除只影响对应卡", async () => {
    const user = userEvent.setup();
    const a = subscription({ id: "sub-a", name: "早报", source: "schedule" });
    const b = subscription({ id: "sub-b", name: "晚报", source: "schedule" });
    const card = (id: string, subscriptionId: string): SpaceEvent => ({
      ...externalEvent(null, "schedule"), key: `msg:${id}`,
      entry: entry(id, { kind: "external", from: { kind: "external", source: "schedule" }, subscriptionId, eventId: `evt-${id}` }),
    });
    setModel({ subscriptions: [b, a] });
    render(<><SpaceEventBlock event={card("a", a.id)} spaceId={SPACE} tabKey="coordinator" /><SpaceEventBlock event={card("b", b.id)} spaceId={SPACE} tabKey="coordinator" /></>);
    await user.click(screen.getByRole("button", { name: "早报" }));
    expect(viewStore.getState().settingsTarget).toEqual({ kind: "subscription", id: a.id });
    await user.click(screen.getByRole("button", { name: "晚报" }));
    expect(viewStore.getState().settingsTarget).toEqual({ kind: "subscription", id: b.id });
    act(() => setModel({ subscriptions: [a, { ...b, enabled: false }] }));
    expect(screen.getByRole("button", { name: "晚报" })).toBeInTheDocument();
    act(() => setModel({ subscriptions: [b] }));
    expect(screen.getAllByText("已删除的订阅")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "晚报" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "早报" })).toBeNull();
  });

  it("旧 A 卡无订阅 id：删除同来源 A 后不能误归属剩余 B，始终未知且无链接", () => {
    const a = subscription({ id: "sub-a", name: "早报", source: "schedule" });
    const b = subscription({ id: "sub-b", name: "晚报", source: "schedule" });
    const old = externalEvent(null, "schedule");
    setModel({ subscriptions: [a, b] });
    block({ ...old, entry: { ...old.entry, subscriptionId: undefined, eventId: "schedule:sub-a:old", preview: "早报的旧消息" } });
    expect(screen.getByText("无法确定的订阅")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    act(() => setModel({ subscriptions: [b] }));
    expect(screen.getByText("早报的旧消息")).toBeInTheDocument();
    expect(screen.getByText("无法确定的订阅")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    act(() => setModel({ subscriptions: [a] }));
    expect(screen.getByText("无法确定的订阅")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    act(() => setModel({ subscriptions: [] }));
    expect(screen.getByText("无法确定的订阅")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("头写「外部 · 来源 · 发送人」，订阅名可点，进设置页打开这一条", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [subscription()] });
    block(externalEvent(null));
    expect(screen.getByText("外部 · GitHub · 小李")).toBeInTheDocument();
    expect(screen.getByText(/来自外面，不是你的指令/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "官网仓库" }));
    expect(viewStore.getState()).toMatchObject({ screen: "settings", settingsSection: "subscriptions", settingsTarget: { kind: "subscription", id: "sub_1" } });
  });

  it("订阅已被删：订阅名灰字，不可点", () => {
    setModel({ subscriptions: [] });
    const event = externalEvent(null);
    block({ ...event, entry: { ...event.entry, subscriptionId: "sub_1" } });
    expect(document.querySelector("[data-subscription-missing]")).toHaveTextContent("已删除的订阅");
    expect(screen.queryByRole("button", { name: "已删除的订阅" })).toBeNull();
  });

  it("没回复三种原因：还没回复、没开允许回复、来源不能回复", () => {
    setModel({ subscriptions: [subscription()] });
    block(externalEvent(null));
    expect(screen.getByText("还没回复")).toBeInTheDocument();
    cleanup();
    setModel({ subscriptions: [subscription({ replyAllowed: false })] });
    block(externalEvent(null));
    expect(screen.getByText("这条订阅没开「允许回复」")).toBeInTheDocument();
    cleanup();
    setModel({ subscriptions: [subscription({ id: "sub_2", source: "schedule" })] });
    block(externalEvent(null, "schedule"));
    expect(screen.getByText("定时发来的话没有回复")).toBeInTheDocument();
  });

  it("有回复时按阶段显示：发送中、已发、失败", () => {
    setModel({ subscriptions: [subscription()], replyStages: new Map([["evt_1", { stage: "reply-pending" }]]) });
    block(externalEvent(replyEntry()));
    expect(screen.getByText("协调 Agent 回复：已收到，马上看")).toBeInTheDocument();
    expect(document.querySelector("[data-reply-row]")).toHaveAttribute("data-reply-row", "sending");
    expect(screen.getByText("发送中")).toBeInTheDocument();
    act(() => setModel({ subscriptions: [subscription()] }));
    expect(screen.getByText("已发")).toBeInTheDocument();
    act(() => setModel({ subscriptions: [subscription()], replyStages: new Map([["evt_1", { stage: "reply-failed", error: "网络不通" }]]) }));
    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.getByText("没发出去：网络不通")).toBeInTheDocument();
  });

  it("失败的回复点「重试」调用重发；被拒绝时 toast 写明原因；进行中不重复发", async () => {
    const user = userEvent.setup();
    const failed = { subscriptions: [subscription()], replyStages: new Map([["evt_1", { stage: "reply-failed" as const, error: "网络不通" }]]) };
    setModel(failed);
    render(<><SpaceEventBlock event={externalEvent(replyEntry())} spaceId={SPACE} tabKey="coordinator" /><SpaceToastHost /></>);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retrySubscriptionReply).toHaveBeenCalledWith(SPACE, "evt_1");
    vi.mocked(retrySubscriptionReply).mockRejectedValueOnce(new Error("这条回复已经发出去了，不用重试。"));
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("status")).toHaveTextContent("这条回复已经发出去了，不用重试。");
    let release: (value: { replyId: string; state: "pending" }) => void = () => undefined;
    vi.mocked(retrySubscriptionReply).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    vi.mocked(retrySubscriptionReply).mockClear();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retrySubscriptionReply).toHaveBeenCalledTimes(1);
    release({ replyId: "rpl_1", state: "pending" });
  });

  it("独立的失败回复行也能重试", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [subscription()], replyStages: new Map([["evt_1", { stage: "reply-failed", error: "超时" }]]) });
    block({ key: "msg:p1", at: AT, involves: ["coordinator"], type: "reply", entry: replyEntry() });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retrySubscriptionReply).toHaveBeenCalledWith(SPACE, "evt_1");
  });

  it("独立的对外回复事件只画一行回复", () => {
    block({ key: "msg:p1", at: AT, involves: ["coordinator"], type: "reply", entry: replyEntry() });
    expect(screen.getByText("协调 Agent 回复：已收到，马上看")).toBeInTheDocument();
    expect(screen.queryByText(/外部 ·/)).toBeNull();
  });
});

describe("ReplyRow", () => {
  it("失败时给了 onRetry 才出「重试」，点一下调用", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<ReplyRow text="好的" status="failed" error="超时" />);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    rerender(<ReplyRow text="好的" status="failed" error="超时" onRetry={onRetry} />);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("KeepCard", () => {
  const keep = (state: "pending" | "kept" | "dismissed"): SpaceEvent => ({ key: "keep:agt_a", at: AT, involves: ["coordinator"], type: "keep", agentId: "agt_a", state });

  it("提议态：「不用」调后端，失败时 toast 原因", async () => {
    const user = userEvent.setup();
    setModel({ members: [member("agt_a", "后端", "idle", true)] });
    render(<><SpaceEventBlock event={keep("pending")} spaceId={SPACE} tabKey="coordinator" /><SpaceToastHost /></>);
    expect(screen.getByText(/这一件做完了，要不要留下它？/)).toBeInTheDocument();
    expect(screen.getByText("留下后进名册，别的 Space 和一对一对话里都能找它。")).toBeInTheDocument();
    vi.mocked(dismissSpaceKeep).mockRejectedValueOnce(new Error("这个 Space 已归档"));
    await user.click(screen.getByRole("button", { name: "不用" }));
    expect(dismissSpaceKeep).toHaveBeenCalledWith(SPACE, "agt_a");
    expect(await screen.findByText("这个 Space 已归档")).toBeInTheDocument();
  });

  it("「留下」开弹窗，确认后把成员改成全局", async () => {
    const user = userEvent.setup();
    setModel({ members: [member("agt_a", "后端", "idle", true)] });
    block(keep("pending"));
    await user.click(screen.getByRole("button", { name: "留下" }));
    await user.click(screen.getByRole("button", { name: "确认留下" }));
    expect(hoisted.store.patch).toHaveBeenCalledTimes(1);
  });

  it("Space 已归档：待处理的卡不出按钮", () => {
    setModel({ members: [member("agt_a", "后端", "idle", true)], state: "archived" });
    block(keep("pending"));
    expect(screen.queryByRole("button", { name: "不用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "留下" })).toBeNull();
  });

  it("已留下：写现在在名册里，加「去名册」；已不用：灰一行", () => {
    setModel({ members: [member("agt_a", "后端")] });
    block(keep("kept"));
    expect(screen.getByText(/留下了，现在在名册里，以后可以直接找它。/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "去名册" })).toBeInTheDocument();
    cleanup();
    block(keep("dismissed"));
    expect(screen.getByText("这次没有留下 后端，它还在这个 Space 里，需要时从它头部的「留下」再来。")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("ProposalCard", () => {
  const proposal = (status: SubscriptionProposal["status"] = "pending"): SubscriptionProposal => ({
    id: "prp_1", spaceId: SPACE, source: "github", name: "官网 PR", filter: { repo: "acme/site", events: ["新 PR", "评论"] }, reason: "你说想盯 PR", proposedAt: AT, status,
  } as SubscriptionProposal);
  const event = (p: SubscriptionProposal): SpaceEvent => ({ key: `proposal:${p.id}`, at: AT, involves: ["coordinator"], type: "proposal", proposal: p });

  it("显示来源、名字、理由和按字段表拼的摘要；「同意并填写」打开订阅表单", async () => {
    const user = userEvent.setup();
    setModel({ proposals: [proposal()] });
    block(event(proposal()));
    expect(screen.getByText("想加一条订阅：GitHub · 官网 PR")).toBeInTheDocument();
    expect(screen.getByText("你说想盯 PR")).toBeInTheDocument();
    expect(document.querySelector("[data-proposal-summary]")).toHaveTextContent("仓库：acme/site · 事件：新 PR、评论");
    await user.click(screen.getByRole("button", { name: "同意并填写" }));
    expect(viewStore.getState()).toMatchObject({ screen: "settings", settingsSection: "subscriptions", settingsTarget: { kind: "new-subscription", proposalId: "prp_1" } });
  });

  it("「不用」直接拒绝并重读提议；失败 toast 原因", async () => {
    const user = userEvent.setup();
    setModel({ proposals: [proposal()] });
    render(<><SpaceEventBlock event={event(proposal())} spaceId={SPACE} tabKey="coordinator" /><SpaceToastHost /></>);
    await user.click(screen.getByRole("button", { name: "不用" }));
    expect(decideSubscriptionProposal).toHaveBeenCalledWith(SPACE, "prp_1", { decision: "reject" });
    expect(hoisted.store.reloadProposals).toHaveBeenCalled();
    vi.mocked(decideSubscriptionProposal).mockRejectedValueOnce(new Error("提议已处理"));
    await user.click(screen.getByRole("button", { name: "不用" }));
    expect(await screen.findByText("提议已处理")).toBeInTheDocument();
  });

  it("已加上 / 已拒绝变灰，归档时待处理不出按钮", () => {
    setModel({ proposals: [proposal("approved")] });
    block(event(proposal("approved")));
    expect(screen.getByText("订阅「官网 PR」已加上。")).toBeInTheDocument();
    cleanup();
    setModel({ proposals: [proposal("rejected")] });
    block(event(proposal("rejected")));
    expect(screen.getByText("没有加「官网 PR」这条订阅。")).toBeInTheDocument();
    cleanup();
    setModel({ proposals: [proposal()], state: "archived" });
    block(event(proposal()));
    expect(screen.queryByRole("button", { name: "同意并填写" })).toBeNull();
  });
});

describe("其他块", () => {
  it("派活卡显示任务现在的状态，点它去看板", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_b", "done")] });
    block({ key: "task:T1", at: AT, involves: ["coordinator", "agt_b"], type: "dispatch", task: task("T1", "agt_b", "assigned") });
    expect(screen.getByText("派给 前端")).toBeInTheDocument();
    expect(screen.getByText("做完")).toBeInTheDocument();
    await user.click(screen.getByRole("button"));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T1" });
  });

  it("看板通知条：铃铛、「看板通知 · 作者：文字」，点它定位这条通知", async () => {
    const user = userEvent.setup();
    block({ key: "notice:N1", at: AT, involves: ["coordinator"], type: "board", text: "发了通知：接口改了", task: null });
    await user.click(screen.getByRole("button", { name: /看板通知 · 协调 Agent：接口改了/ }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "notice", id: "N1" });
  });

  it("加入卡：局部的有标签，第二行写「新建的」", () => {
    setModel({ members: [member("agt_a", "后端", "idle", true)] });
    block({ key: "join:agt_a", at: AT, involves: ["coordinator"], type: "join", member: member("agt_a", "后端", "idle", true) });
    expect(screen.getByText("只在这个 Space")).toBeInTheDocument();
    expect(screen.getByText("新建的")).toBeInTheDocument();
  });

  it("每块最外层带 data-event-key；时间分隔显示今天", () => {
    block(mailEvent());
    expect(document.querySelector("[data-event-key='msg:m1']")).not.toBeNull();
    cleanup();
    render(<TimeDivider at={new Date().toISOString()} />);
    expect(screen.getByText(`今天 ${clockText(new Date().toISOString())}`)).toBeInTheDocument();
  });
});
