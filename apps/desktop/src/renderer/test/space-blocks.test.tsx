import { useState } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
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
import { decideSubscriptionProposal, } from "../api/subscriptions";
import { StreamItems, type StreamContext } from "../components/space/session/SpaceStream";
import { createOpenStore, OpenStoreContext } from "../components/space/session/open-state";
import { buildStream, eventItems } from "../components/space/session/space-timeline";
import { TimeDivider } from "../components/space/blocks/TimeDivider";
import { clockText } from "../components/space/blocks/clock-text";
import { viewStore } from "../components/space/model/view-store";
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
const task = (id: string, assignee: string, status: BoardTask["status"]): BoardTask & { assignee: string } => ({ id, title: `任务${id}`, detail: "", assignee, status, createdAt: AT, updatedAt: AT });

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

type Options = { tab?: string; mode?: "balanced" | "detailed"; received?: Map<string, string>; sent?: Map<string, string>; unsent?: boolean };
const retryReply = vi.fn();

function Stream({ events, tab = "coordinator", mode = "balanced", received = new Map(), sent = new Map(), unsent = false }: Options & { events: SpaceEvent[] }) {
  const [store] = useState(createOpenStore);
  const context: StreamContext = {
    spaceId: SPACE, tabKey: tab, sessionId: "ses_c", workspaceRoot: undefined, mode, lastTurnId: null, received, sent, retryReply,
    openers: { openAttachment: vi.fn(), openSubagent: vi.fn(), openReadFile: vi.fn(), openWorkspaceFile: vi.fn() },
  };
  const items = buildStream({ turns: new Map(), events: eventItems(events, tab, new Map()), replaced: new Set(), coordinator: tab === "coordinator", mode, unsent: (item) => unsent && item.reply });
  return <OpenStoreContext.Provider value={store}><StreamItems items={items.filter((item) => item.kind !== "divider")} context={context} /></OpenStoreContext.Provider>;
}

const block = (event: SpaceEvent | SpaceEvent[], options: Options = {}) => render(<Stream events={Array.isArray(event) ? event : [event]} {...options} />);
const row = () => screen.getAllByRole("button", { expanded: false })[0] as HTMLElement;
const body = () => document.querySelector("[data-traffic-body]");

beforeEach(() => { viewStore.reset(); setModel(); });
afterEach(() => { cleanup(); clearSpaceToast(); vi.clearAllMocks(); });

describe("来往行（均衡）", () => {
  it("发出：一行「发消息给 名字」，不带内容；点开按 Markdown 平铺全文，再点收起", async () => {
    const user = userEvent.setup();
    block(mailEvent(), { tab: "agt_a", sent: new Map([["m1", "**全文**在这里"]]) });
    expect(screen.getByText("发消息给")).toBeInTheDocument();
    expect(screen.queryByText(/接口定好了/)).toBeNull();
    expect(document.querySelector("[data-actspace-mark]")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "发消息给 前端" }));
    expect(body()?.querySelector("strong")).toHaveTextContent("全文");
    await user.click(screen.getByRole("button", { name: "发消息给 前端" }));
    expect(body()).toBeNull();
  });

  it("收到：「收到 名字 的消息」；展开用会话里读到的原文，没有就用流水预览，满 80 字末尾补「…」", async () => {
    const user = userEvent.setup();
    block(mailEvent(), { tab: "agt_b", received: new Map([["m1", "读到的原文"]]) });
    expect(screen.getByText("的消息")).toBeInTheDocument();
    await user.click(row());
    expect(body()).toHaveTextContent("读到的原文");
    cleanup();
    block(mailEvent(entry("m2", { preview: "长".repeat(80) })), { tab: "agt_b" });
    await user.click(row());
    expect(body()).toHaveTextContent(`${"长".repeat(80)}…`);
  });

  it("点名字开它的标签；协调 Agent 和已删除的成员分别可点、不可点", async () => {
    const user = userEvent.setup();
    block(mailEvent(), { tab: "agt_b" });
    await user.click(screen.getByRole("button", { name: "后端" }));
    expect(viewStore.getState().spaces[SPACE]?.activeTab).toBe("agt_a");
    expect(body()).toBeNull();
    cleanup();
    block(mailEvent(entry("m3", { from: { kind: "agent", agentId: "agt_gone", name: "旧成员" } })), { tab: "agt_b" });
    expect(screen.queryByRole("button", { name: "旧成员" })).toBeNull();
    expect(screen.getByText("旧成员")).toBeInTheDocument();
  });

  it("发给全体写「所有人」不带图标；超过 3 个写「等 N 位」", () => {
    const members = ["a", "b", "c", "d", "e"].map((id) => member(`agt_${id}`, id.toUpperCase()));
    setModel({ members });
    const to = (ids: string[]): SpaceParty[] => ids.map((id) => ({ kind: "agent", agentId: `agt_${id}` }));
    block(mailEvent(entry("m1", { from: { kind: "coordinator" }, to: to(["a", "b", "c", "d", "e"]) })));
    expect(screen.getByRole("button", { name: "发消息给 所有人" })).toBeInTheDocument();
    expect(document.querySelector("[data-actspace-mark]")).toBeNull();
    cleanup();
    block(mailEvent(entry("m2", { from: { kind: "coordinator" }, to: to(["a", "b", "c", "d"]) })));
    expect(screen.getByText("等 4 位")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-peer]")).toHaveLength(3);
  });

  it("成员的结果是「收到 X 的消息」，内容是流水预览；空的写「（空内容）」", async () => {
    const user = userEvent.setup();
    block([resultEvent("failed"), { ...resultEvent("done"), entry: entry("r2", { kind: "result", from: A, to: [{ kind: "coordinator" }], outcome: "done", preview: "  " }) } as SpaceEvent]);
    expect(screen.getAllByRole("button", { name: "收到 后端 的消息" })).toHaveLength(2);
    const rows = screen.getAllByRole("button", { expanded: false }).filter((item) => item.getAttribute("aria-label"));
    await user.click(rows[0] as HTMLElement);
    expect(body()).toHaveTextContent("这是正文");
    await user.click(rows[1] as HTMLElement);
    expect(document.querySelectorAll("[data-traffic-body]")[1]).toHaveTextContent("（空内容）");
  });

  it("等你决定的提醒不画", () => {
    const { container } = block(resultEvent("approval-wait"));
    expect(container).toBeEmptyDOMElement();
  });

  it("时间和箭头平时占位但不可见，展开后出现", async () => {
    const user = userEvent.setup();
    block(mailEvent(), { tab: "agt_b" });
    const meta = document.querySelector("[data-traffic-meta]") as HTMLElement;
    expect(meta).toHaveClass("opacity-0");
    await user.click(row());
    expect(meta).toHaveClass("opacity-100");
  });
});

describe("来往行（详细）", () => {
  it("写「收到」或「发给」，名字用成员色，带 16px 头像和第一段内容；点开看全文", async () => {
    const user = userEvent.setup();
    block(mailEvent(), { tab: "agt_b", mode: "detailed", received: new Map([["m1", "第一段话\n接着\n\n第二段"]]) });
    expect(screen.getByText("收到")).toBeInTheDocument();
    expect(screen.queryByText("的消息")).toBeNull();
    expect(document.querySelector("[data-peer]")).toHaveClass("text-space-member-1");
    expect(document.querySelector("[data-actspace-mark]")).toBeNull();
    expect(document.querySelector("[data-traffic-preview]")).toHaveTextContent("第一段话 接着");
    expect(document.querySelector("[data-traffic-preview]")).not.toHaveTextContent("第二段");
    await user.click(row());
    expect(body()).toHaveTextContent("第二段");
    // 展开后行上不再重复预览，收起恢复。
    expect(document.querySelector("[data-traffic-preview]")).toBeNull();
    await user.click(screen.getByRole("button", { expanded: true }));
    expect(document.querySelector("[data-traffic-preview]")).not.toBeNull();
    cleanup();
    block(mailEvent(), { tab: "agt_a", mode: "detailed" });
    expect(screen.getByText("发给")).toBeInTheDocument();
    expect(document.querySelector("[data-peer]")).toHaveClass("text-space-member-2");
  });
});

describe("外部消息和回复", () => {
  it("各占一行：「收到 {发送人} 的消息」「发消息给 {发送人}」，回复行尾常显状态", async () => {
    setModel({ subscriptions: [subscription()] });
    block(externalEvent(replyEntry()));
    expect(screen.getByRole("button", { name: "收到 小李 的消息" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发消息给 小李" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "小李" })).toBeNull();
    expect(screen.getByText("已发出")).toBeInTheDocument();
    cleanup();
    setModel({ replyStages: new Map([["evt_1", { stage: "reply-pending" }]]) });
    block(externalEvent(replyEntry()));
    expect(screen.getByText("发送中")).toBeInTheDocument();
  });

  it("还没回复时只有收到的一行", () => {
    block(externalEvent(null));
    expect(document.querySelectorAll("[data-event-key]")).toHaveLength(1);
    expect(screen.queryByText("还没回复")).toBeNull();
  });

  it("没发出去：写原因，「重发」调用重发", async () => {
    const user = userEvent.setup();
    setModel({ replyStages: new Map([["evt_1", { stage: "reply-failed", error: "超时" }]]) });
    block(externalEvent(replyEntry()));
    expect(screen.getByText("没发出去：超时")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重发" }));
    expect(retryReply).toHaveBeenCalledWith("evt_1");
  });

  it.each(["飞书 Agent", "ou_78ac4b9e15c6f03ec924a4d6b6febc"])("飞书（name=%s）不露内部 id，图标用来源的", (name) => {
    const event = externalEvent(null, "feishu");
    block({ ...event, entry: { ...event.entry, from: { kind: "external", source: "feishu", ...(name.startsWith("ou_") ? { name } : {}) } } });
    expect(screen.getByRole("button", { name: "收到 飞书 的消息" })).toBeInTheDocument();
    expect(document.querySelector("[data-source-icon='feishu']")).not.toBeNull();
  });

  it("展开用去掉订阅包装的原文，没有时用流水预览", async () => {
    const user = userEvent.setup();
    block(externalEvent(null), { received: new Map([["x1", "完整的外部原文"]]) });
    await user.click(row());
    expect(body()).toHaveTextContent("完整的外部原文");
  });
});

const dispatch = (id = "T1", assignee = "agt_b"): SpaceEvent => ({ key: `task:${id}`, at: AT, involves: ["coordinator", assignee], type: "dispatch", task: task(id, assignee, "assigned") });

describe("派活", () => {
  it("均衡：「派活给 A、B」点开是列表，状态跟着看板走，点一行定位任务", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_a", "done"), task("T2", "agt_b", "in-progress")] });
    block([dispatch("T1", "agt_a"), dispatch("T2")]);
    expect(screen.getByText("后端、前端")).toBeInTheDocument();
    expect(document.querySelector("[data-dispatch-list]")).toBeNull();
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(Array.from(document.querySelectorAll("[data-task-status]")).map((item) => item.textContent)).toEqual(["做完", "进行中"]);
    await user.click(screen.getByRole("button", { name: /任务T2/ }));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T2" });
  });

  it("详细：直接显示列表", () => {
    block(dispatch(), { mode: "detailed" });
    expect(screen.queryByText("派活给")).toBeNull();
    expect(document.querySelector("[data-dispatch-list] [data-event-key='task:T1']")).not.toBeNull();
  });

  it("成员标签画「任务」卡：头部是标题和现在的状态，没写要求时淡色，点头部定位任务", async () => {
    const user = userEvent.setup();
    setModel({ tasks: [task("T1", "agt_b", "in-progress")] });
    block(dispatch(), { tab: "agt_b" });
    const card = document.querySelector("[data-event-key='task:T1']") as HTMLElement;
    expect(card).toHaveTextContent("协调 Agent 派来 任务T1");
    expect(card.querySelector("[data-task-status]")).toHaveTextContent("进行中");
    expect(card.querySelector("[data-task-detail]")).toHaveTextContent("没有写具体要求");
    expect(card.querySelector("[data-task-detail]")).toHaveClass("text-text-faint");
    await user.click(within(card).getByRole("button"));
    expect(viewStore.getState().spaces[SPACE]?.highlight).toMatchObject({ kind: "task", id: "T1" });
    expect(card.querySelector("[data-task-path]")).toBeNull();
  });

  it("任务在别的任务下面：「任务」卡多一行各级上级", () => {
    const group = (id: string, title: string, parent?: string): BoardTask => ({ id, title, detail: "", status: "planned", createdAt: AT, updatedAt: AT, ...(parent ? { parent } : {}) });
    setModel({ tasks: [group("T7", "登录改造"), group("T8", "后端", "T7"), { ...task("T1", "agt_b", "assigned"), parent: "T8" }] });
    block(dispatch(), { tab: "agt_b" });
    expect(document.querySelector("[data-event-key='task:T1'] [data-task-path]")).toHaveTextContent("T7 登录改造 › T8 后端");
  });
});

describe("成员加入、看板通知、收起行", () => {
  const join = (id: string, name: string): SpaceEvent => ({ key: `join:${id}`, at: AT, involves: ["coordinator", id], type: "join", member: member(id, name) });

  it("连续加入合成一行", () => {
    block([join("agt_a", "后端"), join("agt_b", "前端")]);
    expect(document.querySelectorAll("[data-event-key]")).toHaveLength(1);
    expect(document.querySelector("[data-event-key]")).toHaveTextContent("后端、前端 加入了");
  });

  it("看板通知：别人发的是「收到 X 的消息」，自己发的是「发消息给 所有人」", () => {
    const notice: SpaceEvent = { key: "notice:N1", at: AT, involves: ["coordinator", "agt_a"], type: "board", text: "接口改了", task: null };
    block(notice, { tab: "agt_a" });
    expect(screen.getByRole("button", { name: "收到 协调 Agent 的消息" })).toBeInTheDocument();
    cleanup();
    block(notice);
    expect(screen.getByRole("button", { name: "发消息给 所有人" })).toBeInTheDocument();
  });

  it("群发的头像最多叠 4 个；箭头平时占位不可见", () => {
    const ids = ["a", "b", "c", "d", "e", "f"].map((id) => `agt_${id}`);
    setModel({ members: ids.map((id) => member(id, id)) });
    const toAll = (id: string) => mailEvent(entry(id, { from: { kind: "coordinator" }, to: ids.map((agentId) => ({ kind: "agent", agentId })) }));
    block([toAll("m1"), toAll("m2"), toAll("m3"), toAll("m4"), { key: "join:agt_a", at: "9999-12-31T00:00:00.000Z", involves: ["coordinator"], type: "join", member: member("agt_a", "后端") }]);
    expect(document.querySelector("[data-fold-avatars]")?.children).toHaveLength(4);
    expect(document.querySelector("[data-quiet-chevron]")).toHaveClass("opacity-0", "group-hover/fold:opacity-100");
  });

  it("来往多了收成一行：头像叠和条数；点开按时间平铺；没发出去的收着时也露在下面", async () => {
    const user = userEvent.setup();
    setModel({ replyStages: new Map([["evt_1", { stage: "reply-failed", error: "超时" }]]) });
    const later = externalEvent(replyEntry());
    block([mailEvent(entry("m1")), mailEvent(entry("m2")), later, mailEvent(entry("m3")), { key: "join:agt_a", at: "9999-12-31T00:00:00.000Z", involves: ["coordinator"], type: "join", member: member("agt_a", "后端") }], { unsent: true });
    const fold = document.querySelector("[data-fold]") as HTMLElement;
    expect(fold).not.toBeNull();
    expect(within(fold).getByRole("button", { name: "重发" })).toBeInTheDocument();
    await user.click(within(fold).getByRole("button", { name: /条消息/ }));
    expect(within(fold).getAllByRole("button", { name: "重发" })).toHaveLength(1);
    expect(fold.querySelectorAll("[data-event-key]").length).toBeGreaterThan(1);
  });
});

describe("KeepCard", () => {
  const keep = (state: "pending" | "kept" | "dismissed"): SpaceEvent => ({ key: "keep:agt_a", at: AT, involves: ["coordinator"], type: "keep", agentId: "agt_a", state });

  it("提议态：「不用」调后端，失败时 toast 原因", async () => {
    const user = userEvent.setup();
    setModel({ members: [member("agt_a", "后端", "idle", true)] });
    block(keep("pending")); render(<SpaceToastHost />);
    expect(screen.getByText(/这一件做完了，要不要留下它？/)).toBeInTheDocument();
    expect(screen.queryByText("留下后进名册，别的 Space 和一对一对话里都能找它。")).toBeNull();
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
    block(event(proposal())); render(<SpaceToastHost />);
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

describe("时间分隔", () => {
  it("写今天的时刻", () => {
    render(<TimeDivider at={new Date().toISOString()} />);
    expect(screen.getByText(`今天 ${clockText(new Date().toISOString())}`)).toBeInTheDocument();
  });
});
