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
      { kind: "feishu", displayName: "飞书", supportsReply: true, configSchema: { account: [], filter: [] } },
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

describe("SentMailRow（发出的信）", () => {
  it("一行写「发给 X」和预览，点行展开正文和「看和 X 的往来」，再点收起", async () => {
    const user = userEvent.setup();
    block(mailEvent(), "agt_a");
    expect(screen.getByText("发给 前端")).toBeInTheDocument();
    expect(screen.getByText("接口定好了，你可以接了。")).toBeInTheDocument();
    expect(document.querySelector("[data-row-text]")).toBeNull();
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("接口定好了");
    // 展开后一行里不再重复正文。
    expect(screen.getAllByText("接口定好了，你可以接了。")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "看和 前端 的往来" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { expanded: true }));
    expect(document.querySelector("[data-row-text]")).toBeNull();
  });

  it("发给多人写「发给 N 人」；预览满 80 字展开时末尾补「…」", async () => {
    const user = userEvent.setup();
    const long = "长".repeat(80);
    block(mailEvent(entry("m2", { to: [B, { kind: "coordinator" }], preview: long })), "agt_a");
    expect(screen.getByText("发给 2 人")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent(`${long}…`);
  });

  it("被定位到时自动展开并清掉高亮", () => {
    block(mailEvent(), "agt_a");
    act(() => viewActions.highlightMessage(SPACE, "msg:m1"));
    expect(document.querySelector("[data-row-text]")).not.toBeNull();
    expect(viewStore.getState().spaces[SPACE]?.highlight).toBeNull();
  });

  it("点「看和 X 的往来」开气泡：列出两人之间的信，没有时写「还没有往来。」", async () => {
    const user = userEvent.setup();
    setModel({ messages: [entry("m1"), entry("m3", { from: B, to: [A], preview: "收到" })] });
    block(mailEvent(), "agt_a");
    await user.click(screen.getByRole("button", { expanded: false }));
    await user.click(screen.getByRole("button", { name: "看和 前端 的往来" }));
    const bubble = await screen.findByRole("dialog");
    expect(within(bubble).getByText("后端 和 前端")).toBeInTheDocument();
    expect(within(bubble).getByText("2 条")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    setModel({ messages: [] });
    await user.click(screen.getByRole("button", { name: "看和 前端 的往来" }));
    expect(await screen.findByText("还没有往来。")).toBeInTheDocument();
  });
});

describe("MailInputRow（来信输入行）", () => {
  it("一行：对方名字、「来信」、预览；点开平铺全文和「看和 X 的往来」", async () => {
    const user = userEvent.setup();
    block(mailEvent(), "agt_b");
    expect(screen.getByText("后端")).toBeInTheDocument();
    expect(document.querySelector("[data-input-verb]")).toHaveTextContent("来信");
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("接口定好了");
    expect(screen.getByRole("button", { name: "看和 后端 的往来" })).toBeInTheDocument();
  });

  it("展开用会话里读到的原文（fullText），没有就用流水预览", async () => {
    const user = userEvent.setup();
    render(<SpaceEventBlock event={mailEvent()} spaceId={SPACE} tabKey="agt_b" fullText="这是被读到时的完整原文，比预览长得多。" />);
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("这是被读到时的完整原文，比预览长得多。");
  });

  it("被定位到时自动展开并清掉高亮", () => {
    block(mailEvent(), "agt_b");
    act(() => viewActions.highlightMessage(SPACE, "msg:m1"));
    expect(document.querySelector("[data-row-text]")).not.toBeNull();
    expect(viewStore.getState().spaces[SPACE]?.highlight).toBeNull();
  });
});

describe("ResultInputRow（结果通知输入行）", () => {
  const cases: [SpaceResultOutcome, string, string | null, string][] = [
    ["done", "做完一轮", null, "text-operational"],
    ["failed", "失败", "失败", "text-danger"],
    ["step-limit", "卡住", "到步数上限了", "text-warning"],
    ["stopped", "被你停下", null, "text-text-faint"],
    ["interrupted", "被打断", null, "text-text-faint"],
  ];
  it.each(cases)("%s 写「后端 %s」，展开后看原因", async (outcome, label, reason, tone) => {
    const user = userEvent.setup();
    block(resultEvent(outcome));
    expect(screen.getByText("后端")).toBeInTheDocument();
    const verb = document.querySelector("[data-input-verb]");
    expect(verb).toHaveTextContent(label);
    expect(verb).toHaveClass(tone);
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("这是正文");
    const tag = document.querySelector("[data-outcome-reason]");
    if (reason) expect(tag).toHaveTextContent(reason); else expect(tag).toBeNull();
  });

  it("等你决定（remind）不画", () => {
    const { container } = block(resultEvent("approval-wait"));
    expect(container).toBeEmptyDOMElement();
  });

  it("名下还有没做完的活时，脚注列出任务号，点任务号去看板；「去它的标签」开它的标签", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_a", "in-progress"), task("T2", "agt_a", "done"), task("T5", "agt_a", "blocked")] });
    block(resultEvent("done"));
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText(/名下还没做完的：/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "T2" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "T5" }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T5" });
    await user.click(screen.getByRole("button", { name: "去它的标签" }));
    expect(viewStore.getState().spaces[SPACE]?.activeTab).toBe("agt_a");
  });
});

describe("ExternalInputRow（外部消息输入行）", () => {
  it("一行：发送人、「来源 · 订阅 · 外面来的」、预览；展开后全文和脚注", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [subscription()] });
    block(externalEvent(null));
    expect(screen.getByText("小李")).toBeInTheDocument();
    expect(document.querySelector("[data-input-verb]")).toHaveTextContent("GitHub · 官网仓库 · 外面来的");
    expect(document.querySelector("[data-source-icon='github']")).not.toBeNull();
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("有人提了新 PR");
    expect(screen.getByText("来自外面，不是你的指令")).toBeInTheDocument();
  });

  it("空内容、早期记录明确显示成淡色", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [subscription()] });
    const event = externalEvent(null);
    block({ ...event, entry: { ...event.entry, preview: " \n\t" } });
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("（空内容）");
    expect(document.querySelector("[data-row-text]")).toHaveClass("text-text-faint");
    cleanup();
    block({ ...event, entry: { ...event.entry, preview: "（早期记录，没有保存内容预览）" } });
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveClass("text-text-faint");
  });

  it("同来源两条订阅按 id 显示并打开各自设置，删除只影响对应行", async () => {
    const user = userEvent.setup();
    const a = subscription({ id: "sub-a", name: "早报", source: "schedule" });
    const b = subscription({ id: "sub-b", name: "晚报", source: "schedule" });
    const card = (id: string, subscriptionId: string): SpaceEvent => ({
      ...externalEvent(null, "schedule"), key: `msg:${id}`,
      entry: entry(id, { kind: "external", from: { kind: "external", source: "schedule" }, subscriptionId, eventId: `evt-${id}` }),
    });
    setModel({ subscriptions: [b, a] });
    render(<><SpaceEventBlock event={card("a", a.id)} spaceId={SPACE} tabKey="coordinator" /><SpaceEventBlock event={card("b", b.id)} spaceId={SPACE} tabKey="coordinator" /></>);
    for (const head of screen.getAllByRole("button", { expanded: false })) await user.click(head);
    await user.click(screen.getByRole("button", { name: "早报" }));
    expect(viewStore.getState().settingsTarget).toEqual({ kind: "subscription", id: a.id });
    await user.click(screen.getByRole("button", { name: "晚报" }));
    expect(viewStore.getState().settingsTarget).toEqual({ kind: "subscription", id: b.id });
    act(() => setModel({ subscriptions: [b] }));
    expect(document.querySelectorAll("[data-subscription-missing]")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "晚报" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "早报" })).toBeNull();
  });

  it("旧记录没有订阅 id：始终写「无法确定的订阅」，不误归属同来源的别条", async () => {
    const user = userEvent.setup();
    const a = subscription({ id: "sub-a", name: "早报", source: "schedule" });
    const b = subscription({ id: "sub-b", name: "晚报", source: "schedule" });
    const old = externalEvent(null, "schedule");
    setModel({ subscriptions: [a, b] });
    block({ ...old, entry: { ...old.entry, subscriptionId: undefined, eventId: "schedule:sub-a:old", preview: "早报的旧消息" } });
    await user.click(screen.getByRole("button", { expanded: false }));
    for (const subs of [[a, b], [b], [a], []]) {
      act(() => setModel({ subscriptions: subs }));
      expect(document.querySelector("[data-subscription-missing]")).toHaveTextContent("无法确定的订阅");
      expect(screen.queryByRole("button", { name: /早报|晚报/ })).toBeNull();
    }
  });

  it.each([undefined, "schedule"])("没有发送人名字的来源（定时，name=%s）：粗体写来源显示名，不露内部 id，也不在后面再写一遍", (name) => {
    const a = subscription({ id: "sub-a", name: "早报", source: "schedule" });
    setModel({ subscriptions: [a] });
    const base = externalEvent(null, "schedule");
    const from = name === undefined ? { kind: "external" as const, source: "schedule" } : { kind: "external" as const, source: "schedule", name };
    block({ ...base, entry: entry("s1", { kind: "external", from, subscriptionId: a.id, eventId: "evt-s1" }) });
    const head = screen.getByRole("button", { expanded: false });
    expect(head).toHaveTextContent("定时");
    expect(head).not.toHaveTextContent("schedule");
    expect(head.querySelector("[data-input-verb]")).toHaveTextContent(/^早报 · 外面来的$/);
  });

  it.each(["飞书 Agent", "ou_78ac4b9e15c6f03ec924a4d6b6febc"])("飞书（name=%s）：粗体写渠道名，不露 open_id，后面不再写一遍渠道名，图标是飞书标志", (name) => {
    const channel = subscription({ id: "sub-fs", name: "飞书 Agent", source: "feishu" });
    setModel({ subscriptions: [channel] });
    const base = externalEvent(null, "feishu");
    block({ ...base, entry: entry("f1", { kind: "external", from: { kind: "external", source: "feishu", name }, subscriptionId: channel.id, eventId: "evt-f1" }) });
    const head = screen.getByRole("button", { expanded: false });
    expect(head).toHaveTextContent("飞书 Agent");
    expect(head).not.toHaveTextContent("ou_");
    expect(head.querySelector("[data-input-verb]")).toHaveTextContent(/^飞书 · 外面来的$/);
    expect(document.querySelector("[data-source-icon='feishu'] [data-mark='feishu']")).not.toBeNull();
  });

  it("订阅名可点，进设置页打开这一条", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [subscription()] });
    block(externalEvent(null));
    await user.click(screen.getByRole("button", { expanded: false }));
    await user.click(screen.getByRole("button", { name: "官网仓库" }));
    expect(viewStore.getState()).toMatchObject({ screen: "settings", settingsSection: "subscriptions", settingsTarget: { kind: "subscription", id: "sub_1" } });
  });

  it("订阅已被删：写「已删除的订阅」，不可点", async () => {
    const user = userEvent.setup();
    setModel({ subscriptions: [] });
    const event = externalEvent(null);
    block({ ...event, entry: { ...event.entry, subscriptionId: "sub_1" } });
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-subscription-missing]")).toHaveTextContent("已删除的订阅");
    expect(screen.queryByRole("button", { name: "已删除的订阅" })).toBeNull();
  });

  it("回复行不用展开就看得到：没回复三种原因", () => {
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

  it("有回复时按阶段显示：发送中、已发、失败（不展开）", () => {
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
    expect(screen.queryByText(/外面来的/)).toBeNull();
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

  it("归档时待处理不出按钮", () => {
    setModel({ proposals: [proposal()], state: "archived" });
    block(event(proposal()));
    expect(screen.queryByRole("button", { name: "同意并填写" })).toBeNull();
  });
});

describe("其他块", () => {
  const dispatch = (id = "T1", assignee = "agt_b", at = "assigned" as BoardTask["status"]): SpaceEvent => ({ key: `task:${id}`, at: AT, involves: ["coordinator", assignee], type: "dispatch", task: task(id, assignee, at) });

  it("提醒（remind）事件不画", () => {
    const { container } = block(resultEvent("approval-wait"));
    expect(container).toBeEmptyDOMElement();
  });

  it("成员标签里的 mail 但发信人是别人 -> 输入行，发信人是自己 -> 发出的信行", () => {
    block(mailEvent(), "agt_b");
    expect(document.querySelector("[data-input-verb]")).not.toBeNull();
    cleanup();
    block(mailEvent(), "agt_a");
    expect(document.querySelector("[data-input-verb]")).toBeNull();
    expect(screen.getByText("发给 前端")).toBeInTheDocument();
  });

  it("每块最外层带 data-event-key 的行没有边框和底色（悬停才有底）", () => {
    block(mailEvent(), "agt_a");
    const section = document.querySelector("[data-event-key='msg:m1']") as HTMLElement;
    expect(section.className).not.toMatch(/\bborder\b|bg-surface/);
    expect(screen.getByRole("button", { expanded: false })).toHaveClass("hover:bg-hover-overlay");
  });

  it("派活行（协调 Agent 标签）显示任务现在的状态；点行展开具体要求，没写时淡色「没有写具体要求」", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_b", "done")] });
    block(dispatch());
    expect(screen.getByText("T1")).toBeInTheDocument();
    expect(screen.getByText("任务T1")).toBeInTheDocument();
    expect(screen.getByText("前端")).toBeInTheDocument();
    expect(document.querySelector("[data-task-status]")).toHaveTextContent("做完");
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("具体要求")).toBeInTheDocument();
    expect(screen.getByText("没有写具体要求")).toHaveClass("text-text-faint");
    cleanup();
    setModel({ tasks: [{ ...task("T1", "agt_b", "in-progress"), detail: "先看接口再动手" }] });
    block(dispatch());
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(document.querySelector("[data-row-text]")).toHaveTextContent("先看接口再动手");
  });

  it("派活行：「去看板」去看板高亮这条任务，「看往来」开和这个成员的往来气泡", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_b", "assigned")], messages: [entry("m5", { from: { kind: "coordinator" }, to: [B] })] });
    block(dispatch());
    await user.click(screen.getByRole("button", { expanded: false }));
    await user.click(screen.getByRole("button", { name: "去看板" }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T1" });
    await user.click(screen.getByRole("button", { name: "看往来" }));
    const bubble = await screen.findByRole("dialog");
    expect(within(bubble).getByText("协调 Agent 和 前端")).toBeInTheDocument();
  });

  it("派活行认合进来的那封信：动态面板点那封信（msg key）也落到这一行并展开", () => {
    render(<SpaceEventBlock event={dispatch()} spaceId={SPACE} tabKey="coordinator" mailKey="msg:m9" />);
    expect(document.querySelector("[data-row-text]")).toBeNull();
    act(() => viewActions.highlightMessage(SPACE, "msg:m9"));
    expect(document.querySelector("[data-row-text]")).not.toBeNull();
    expect(viewStore.getState().spaces[SPACE]?.highlight).toBeNull();
  });

  it("「任务」卡（成员标签）：头部「协调 Agent 派来 T1 · 标题」+「任务」标签，正文是具体要求，底下「去看板看 T1 ›」", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [{ ...task("T1", "agt_b", "assigned"), detail: "整理 Inbox 里的 5 个文件" }] });
    block(dispatch(), "agt_b");
    const card = document.querySelector("[data-event-key='task:T1']") as HTMLElement;
    expect(within(card).getByText(/协调 Agent 派来/)).toBeInTheDocument();
    expect(within(card).getByText("T1")).toBeInTheDocument();
    expect(within(card).getByText("任务")).toBeInTheDocument();
    expect(card.querySelector("[data-task-detail]")).toHaveTextContent("整理 Inbox 里的 5 个文件");
    await user.click(within(card).getByRole("button", { name: "去看板看 T1 ›" }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T1" });
  });

  it("「任务」卡没写具体要求时写淡色「没有写具体要求」；动态面板点合进来的信时这张卡亮起", () => {
    render(<SpaceEventBlock event={dispatch()} spaceId={SPACE} tabKey="agt_b" mailKey="msg:m9" />);
    expect(document.querySelector("[data-task-detail]")).toHaveTextContent("没有写具体要求");
    expect(document.querySelector("[data-task-detail]")).toHaveClass("text-text-faint");
    act(() => viewActions.highlightMessage(SPACE, "msg:m9"));
    expect(document.querySelector("[data-event-key='task:T1']")).toHaveClass("space-lit");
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
