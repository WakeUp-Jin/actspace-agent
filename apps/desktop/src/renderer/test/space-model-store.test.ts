import { describe, expect, it, vi } from "vitest";
import type { BoardChange, BoardSnapshot, SpaceChange, SpaceDetail, SpaceMessagePage, SubscriptionProposal, SubscriptionView } from "@actspace/shared";
import type { SpaceWatchHandlers } from "../api/space-call";
import {
  MESSAGE_PAGE_SIZE, applyBoardChange, createSpaceStore, mergeMessage, prependPage, type SpaceLiveEvent, type SpaceStoreApi,
} from "../components/space/model/space-store";
import { COORD, agent, makeDetail, makeEntry, makeMember, makeTask } from "./space-panel-fixtures";

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

const emptyBoard = (version = 0): BoardSnapshot => ({ spaceId: "spc_test", version, tasks: [], notices: [] });
const boardAdded = (seq: number, id: string): BoardChange => ({ type: "task-added", task: makeTask(id, "fe"), seq, at: "", by: { kind: "coordinator" } }) as BoardChange;

function harness(overrides: Partial<SpaceStoreApi> = {}) {
  let handlers!: SpaceWatchHandlers<SpaceDetail | null, SpaceChange>;
  const unsub = vi.fn();
  const observe = vi.fn((_id: string, h: SpaceWatchHandlers<SpaceDetail | null, SpaceChange>) => { handlers = h; return unsub; });
  const api: SpaceStoreApi = {
    observe,
    board: vi.fn(async () => emptyBoard()),
    messages: vi.fn(async (): Promise<SpaceMessagePage> => ({ entries: [] })),
    library: vi.fn(async () => []),
    subscriptions: vi.fn(async () => [] as SubscriptionView[]),
    proposals: vi.fn(async () => [] as SubscriptionProposal[]),
    ...overrides,
  };
  const store = createSpaceStore("spc_test", api);
  const live: SpaceLiveEvent[] = [];
  store.onLive((event) => live.push(event));
  const open = () => store.subscribe(() => undefined);
  return { api, store, observe, unsub, live, open, handlers: () => handlers, change: (change: SpaceChange) => handlers.onChange(change) };
}

describe("纯合并函数", () => {
  it("mergeMessage 按顺序号插入，重复的 seq 或 id 原样返回同一个数组（幂等）", () => {
    const a = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] });
    const b = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] });
    const list = mergeMessage([b], a);
    expect(list.map((e) => e.seq)).toEqual([a.seq, b.seq]);
    expect(mergeMessage(list, a)).toBe(list);
    expect(mergeMessage(list, { ...a, seq: 9999 })).toBe(list);
  });

  it("prependPage 把更早的一页接在前面并按 seq 去重；没有新的返回原数组", () => {
    const [a, b, c] = [1, 2, 3].map(() => makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }));
    const list = [c];
    expect(prependPage(list, [a, b, c]).map((e) => e.seq)).toEqual([a.seq, b.seq, c.seq]);
    expect(prependPage(list, [c])).toBe(list);
  });

  it("applyBoardChange：顺序号不大于现状版本的是重复推送，直接忽略", () => {
    const board = emptyBoard(5);
    expect(applyBoardChange(board, boardAdded(5, "T1"))).toBe(board);
    expect(applyBoardChange(board, boardAdded(4, "T1"))).toBe(board);
    const next = applyBoardChange(board, boardAdded(6, "T1"));
    expect(next.version).toBe(6);
    expect(next.tasks.map((t) => t.id)).toEqual(["T1"]);
    expect(applyBoardChange(next, boardAdded(6, "T1"))).toBe(next);
  });
});

describe("现状加载", () => {
  it("订阅才开始读；第一个订阅者触发 observe，最后一个退订后退订并回到初始", async () => {
    const h = harness();
    expect(h.observe).not.toHaveBeenCalled();
    expect(h.store.getState().phase).toBe("loading");
    const off = h.open();
    expect(h.observe).toHaveBeenCalledTimes(1);
    h.handlers().onSnapshot(makeDetail([makeMember("fe")]));
    await flush();
    const state = h.store.getState();
    expect(state.phase).toBe("ready");
    expect(state.detail?.members).toHaveLength(1);
    expect(state.board.status).toBe("ready");
    expect(state.messages.status).toBe("ready");
    expect(state.library.status).toBe("ready");
    expect(state.subscriptions.status).toBe("ready");
    expect(state.proposals.status).toBe("ready");
    expect(h.api.messages).toHaveBeenCalledWith("spc_test", { limit: MESSAGE_PAGE_SIZE });
    off();
    expect(h.unsub).toHaveBeenCalledTimes(1);
    expect(h.store.getState().phase).toBe("loading");
    expect(h.store.getState().detail).toBeNull();
  });

  it("第二个订阅者不重复 observe", () => {
    const h = harness();
    const a = h.open();
    const b = h.open();
    expect(h.observe).toHaveBeenCalledTimes(1);
    a();
    expect(h.unsub).not.toHaveBeenCalled();
    b();
    expect(h.unsub).toHaveBeenCalledTimes(1);
  });

  it("快照是 null：Space 已被删，phase = missing", () => {
    const h = harness();
    h.open();
    h.handlers().onSnapshot(null);
    expect(h.store.getState()).toMatchObject({ phase: "missing", detail: null });
  });

  it("还没有现状时订阅出错 → error 并带中文原因；没有原因给默认文案", () => {
    const h = harness();
    h.open();
    h.handlers().onError?.(new Error("连不上 Host"));
    expect(h.store.getState()).toMatchObject({ phase: "error", message: "连不上 Host" });
    const h2 = harness();
    h2.open();
    h2.handlers().onError?.(new Error(" "));
    expect(h2.store.getState().message).toBe("请稍后重试。");
  });

  it("已有现状后订阅出错不打断界面", () => {
    const h = harness();
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    h.handlers().onError?.(new Error("断了"));
    expect(h.store.getState().phase).toBe("ready");
  });

  it("旁路读取失败只影响它自己那一块", async () => {
    const h = harness({ library: vi.fn(async () => { throw new Error("库读不出来"); }) });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    const state = h.store.getState();
    expect(state.library).toEqual({ status: "error", message: "库读不出来" });
    expect(state.board.status).toBe("ready");
    expect(state.phase).toBe("ready");
  });

  it("reloadLibrary / reloadSubscriptions / reloadProposals / reloadBoard 单独重读", async () => {
    const h = harness();
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    h.store.reloadLibrary(); h.store.reloadSubscriptions(); h.store.reloadProposals(); h.store.reloadBoard();
    await flush();
    expect(h.api.library).toHaveBeenCalledTimes(2);
    expect(h.api.subscriptions).toHaveBeenCalledTimes(2);
    expect(h.api.proposals).toHaveBeenCalledTimes(2);
    expect(h.api.board).toHaveBeenCalledTimes(2);
    expect(h.api.messages).toHaveBeenCalledTimes(1);
  });
});

describe("库的连续重读", () => {
  it("连着读两次，先发出的慢结果晚到也不覆盖后发出的新结果", async () => {
    const first = deferred<never[]>();
    const second = deferred<never[]>();
    const old = { path: "/w/a.md", name: "a.md" } as never;
    const fresh = [old, { path: "/w/b.md", name: "b.md" } as never];
    const library = vi.fn().mockReturnValueOnce(Promise.resolve([])).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const h = harness({ library });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    h.store.reloadLibrary();
    h.store.reloadLibrary();
    second.resolve(fresh as never[]);
    await flush();
    first.resolve([old] as never[]);
    await flush();
    expect(h.store.getState().library).toEqual({ status: "ready", value: fresh });
  });
});

describe("推送合并", () => {
  const ready = async (h: ReturnType<typeof harness>, members = [makeMember("fe")]) => {
    h.open();
    h.handlers().onSnapshot(makeDetail(members));
    await flush();
  };

  it("库变化只转发一次，重读由打开的库面板触发，结果消息仍只发消息事件", async () => {
    const h = harness();
    await ready(h);
    const entry = makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done" });
    h.change({ type: "message", entry });
    h.change({ type: "library-changed" });
    expect(h.live).toEqual([{ type: "message", entry }, { type: "library-changed" }]);
    expect(h.api.library).toHaveBeenCalledTimes(1);
  });

  it("消息推送幂等：重复的不改状态、不再发实时事件", async () => {
    const h = harness();
    await ready(h);
    const entry = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] });
    h.change({ type: "message", entry });
    const after = h.store.getState();
    h.change({ type: "message", entry });
    expect(h.store.getState()).toBe(after);
    expect(h.live.filter((e) => e.type === "message")).toHaveLength(1);
    expect(h.store.getState().liveIds.has(entry.id)).toBe(true);
  });

  it("现状里已有的流水再被推一次：不算实时（不飞）", async () => {
    const entry = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] });
    const h = harness({ messages: vi.fn(async () => ({ entries: [entry] })) });
    await ready(h);
    h.change({ type: "message", entry });
    expect(h.live).toEqual([]);
    expect(h.store.getState().liveIds.size).toBe(0);
  });

  it("pendingMessages：现状回来前先到的推送不丢，也不算实时", async () => {
    const page = deferred<SpaceMessagePage>();
    const h = harness({ messages: vi.fn(() => page.promise) });
    h.open();
    h.handlers().onSnapshot(makeDetail([makeMember("fe")]));
    const old = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "现状里的" });
    const early = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "早到的" });
    h.change({ type: "message", entry: early });
    expect(h.store.getState().messages.status).toBe("loading");
    page.resolve({ entries: [old] });
    await flush();
    const messages = h.store.getState().messages;
    expect(messages.status === "ready" && messages.value.map((e) => e.preview)).toEqual(["现状里的", "早到的"]);
    expect(h.live).toEqual([]);
    expect(h.store.getState().liveIds.size).toBe(0);
  });

  it("pendingMessages 与现状重复的那条只留一份", async () => {
    const page = deferred<SpaceMessagePage>();
    const h = harness({ messages: vi.fn(() => page.promise) });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    const dup = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] });
    h.change({ type: "message", entry: dup });
    page.resolve({ entries: [dup] });
    await flush();
    const messages = h.store.getState().messages;
    expect(messages.status === "ready" && messages.value).toHaveLength(1);
  });

  it("看板推送：现状回来前先攒着，回来后按顺序号补，旧的忽略", async () => {
    const board = deferred<BoardSnapshot>();
    const h = harness({ board: vi.fn(() => board.promise) });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    h.change({ type: "board-changed", change: boardAdded(2, "T2") });
    h.change({ type: "board-changed", change: boardAdded(1, "T1") });
    board.resolve({ ...emptyBoard(1), tasks: [makeTask("T1", "fe")] });
    await flush();
    const value = h.store.getState().board;
    expect(value.status === "ready" && value.value.version).toBe(2);
    expect(value.status === "ready" && value.value.tasks.map((t) => t.id).sort()).toEqual(["T1", "T2"]);
  });

  it("看板推送：新变化发 board 实时事件，重复的不发", async () => {
    const h = harness();
    await ready(h);
    h.change({ type: "board-changed", change: boardAdded(1, "T1") });
    h.change({ type: "board-changed", change: boardAdded(1, "T1") });
    expect(h.live.filter((e) => e.type === "board")).toHaveLength(1);
  });

  it("members-changed：整体替换成员，只给新来的发 member-joined", async () => {
    const h = harness();
    await ready(h);
    h.change({ type: "members-changed", members: [makeMember("fe"), makeMember("be")] });
    expect(h.store.getState().detail?.members.map((m) => m.agentId)).toEqual(["fe", "be"]);
    const joined = h.live.filter((e) => e.type === "member-joined");
    expect(joined).toHaveLength(1);
    h.change({ type: "members-changed", members: [makeMember("fe"), makeMember("be")] });
    expect(h.live.filter((e) => e.type === "member-joined")).toHaveLength(1);
    h.change({ type: "members-changed", members: [makeMember("be")] });
    expect(h.store.getState().detail?.members.map((m) => m.agentId)).toEqual(["be"]);
  });

  it("另一客户端增改删订阅时同步列表，旧的读取结果不能覆盖新的开关", async () => {
    const row: SubscriptionView = {
      id: "sb1", spaceId: "spc_test", name: "回调", source: "webhook", filter: {}, replyAllowed: false, enabled: true, hasSecret: true,
      createdAt: "2026-12-01T00:00:00Z", createdBy: "user", status: { state: "connected" },
    };
    const slow = deferred<SubscriptionView[]>();
    const disabled: SubscriptionView = { ...row, name: "已改名", enabled: false, status: { state: "disabled" } };
    const subscriptions = vi.fn<SpaceStoreApi["subscriptions"]>()
      .mockResolvedValueOnce([]).mockResolvedValueOnce([row]).mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce([disabled]).mockResolvedValueOnce([]);
    const h = harness({ subscriptions });
    await ready(h, []);
    const changed = () => h.change({ type: "subscription", change: { type: "list-changed" } } as SpaceChange);
    changed();
    await flush();
    expect(h.store.getState().subscriptions).toEqual({ status: "ready", value: [row] });
    h.store.reloadSubscriptions();
    changed();
    await flush();
    slow.resolve([row]);
    await flush();
    expect(h.store.getState().subscriptions).toEqual({ status: "ready", value: [disabled] });
    changed();
    await flush();
    expect(h.store.getState().subscriptions).toEqual({ status: "ready", value: [] });
  });

  it("列表还在读取时到来的收件状态不被旧快照覆盖", async () => {
    const row: SubscriptionView = {
      id: "sb1", spaceId: "spc_test", name: "回调", source: "webhook", filter: {}, replyAllowed: false, enabled: true, hasSecret: true,
      createdAt: "2026-12-01T00:00:00Z", createdBy: "user", status: { state: "connected" },
    };
    const slow = deferred<SubscriptionView[]>();
    const subscriptions = vi.fn<SpaceStoreApi["subscriptions"]>().mockResolvedValueOnce([row]).mockReturnValueOnce(slow.promise);
    const h = harness({ subscriptions });
    await ready(h, []);
    h.store.reloadSubscriptions();
    const status = { state: "connected", lastEventAt: "2026-12-04T00:00:00Z" } as const;
    h.change({ type: "subscription", change: { type: "status", subscriptionId: row.id, status } } as SpaceChange);
    slow.resolve([{ ...row, name: "改名" }]);
    await flush();
    expect(subscriptions).toHaveBeenCalledTimes(2);
    expect(h.store.getState().subscriptions).toEqual({ status: "ready", value: [{ ...row, name: "改名", status }] });
  });

  it("首次列表返回前收到已连接状态时补读地址，不因收件重复请求", async () => {
    const row: SubscriptionView = {
      id: "sb1", spaceId: "spc_test", name: "回调", source: "webhook", filter: {}, replyAllowed: false, enabled: true, hasSecret: true,
      createdAt: "2026-12-01T00:00:00Z", createdBy: "user", status: { state: "connecting" },
    };
    const connected: SubscriptionView = { ...row, status: { state: "connected", lastEventAt: "2026-12-02T10:00:00Z" },
      endpoint: `http://127.0.0.1:4318/webhook/${"b".repeat(48)}` };
    const first = deferred<SubscriptionView[]>();
    const subscriptions = vi.fn<SpaceStoreApi["subscriptions"]>().mockReturnValueOnce(first.promise).mockResolvedValueOnce([connected]);
    const h = harness({ subscriptions });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    for (const status of [{ state: "connected" }, connected.status]) {
      h.change({ type: "subscription", change: { type: "status", subscriptionId: "sb1", status } } as SpaceChange);
    }
    first.resolve([row]);
    await flush();
    expect(subscriptions).toHaveBeenCalledTimes(2);
    expect(h.store.getState().subscriptions).toEqual({ status: "ready", value: [connected] });
  });

  it("订阅状态变成已连接时重读列表，拿到来源这时才分配的本机地址；重读失败不弄坏现有列表", async () => {
    const view = (patch: Partial<SubscriptionView>): SubscriptionView => ({
      id: "sb1", spaceId: "spc_test", name: "回调", source: "webhook", filter: {}, replyAllowed: false, enabled: true, hasSecret: true,
      createdAt: "2026-12-01T00:00:00Z", createdBy: "user", status: { state: "connecting" }, ...patch,
    });
    const endpoint = `http://127.0.0.1:4318/webhook/${"c".repeat(48)}`;
    const subscriptions = vi.fn<SpaceStoreApi["subscriptions"]>()
      .mockResolvedValueOnce([view({})])
      .mockResolvedValueOnce([view({ status: { state: "connected" }, endpoint })])
      .mockRejectedValueOnce(new Error("读不出来"));
    const h = harness({ subscriptions });
    await ready(h, []);
    h.change({ type: "subscription", change: { type: "status", subscriptionId: "sb1", status: { state: "connected" } } } as SpaceChange);
    await flush();
    const first = h.store.getState().subscriptions;
    expect(first.status === "ready" && first.value[0]?.endpoint).toBe(endpoint);
    expect(subscriptions).toHaveBeenCalledTimes(2);
    // 已经是连上的，再推同样的状态不重读；变成出错再连上才重读一次，这次读失败，列表保持原样。
    h.change({ type: "subscription", change: { type: "status", subscriptionId: "sb1", status: { state: "connected", lastEventAt: "2026-12-04T00:00:00Z" } } } as SpaceChange);
    await flush();
    expect(subscriptions).toHaveBeenCalledTimes(2);
    h.change({ type: "subscription", change: { type: "status", subscriptionId: "sb1", status: { state: "error", reason: "x" } } } as SpaceChange);
    h.change({ type: "subscription", change: { type: "status", subscriptionId: "sb1", status: { state: "connected" } } } as SpaceChange);
    await flush();
    expect(subscriptions).toHaveBeenCalledTimes(3);
    const after = h.store.getState().subscriptions;
    expect(after.status).toBe("ready");
    expect(after.status === "ready" && after.value[0]?.status.state).toBe("connected");
  });

  it("member-status：按会话改成员状态；pendingInbox 缺省表示清掉旧值；协调 Agent 改 coordinator", async () => {
    const h = harness();
    await ready(h, [makeMember("fe", { status: "stopped", pendingInbox: 3 }), makeMember("be")]);
    h.change({ type: "member-status", sessionId: "ses_fe", role: "worker", state: { status: "working" } } as SpaceChange);
    const fe = h.store.getState().detail?.members.find((m) => m.agentId === "fe");
    expect(fe?.status).toBe("working");
    expect(fe?.pendingInbox).toBeUndefined();
    h.change({ type: "member-status", sessionId: "ses_be", role: "worker", state: { status: "stopped", pendingInbox: 2 } } as SpaceChange);
    expect(h.store.getState().detail?.members.find((m) => m.agentId === "be")).toMatchObject({ status: "stopped", pendingInbox: 2 });
    h.change({ type: "member-status", sessionId: "ses_coord", role: "coordinator", state: { status: "error" } } as SpaceChange);
    expect(h.store.getState().detail?.coordinator.status).toBe("error");
  });

  it("member-status：远程成员（没有本机会话号）按 agentId 对上，不会因为会话号是空串全部匹配；连接和计数跟着状态走", async () => {
    const h = harness();
    await ready(h, [makeMember("agt_peer_a", { location: "server", sessionId: "" }), makeMember("agt_peer_b", { location: "server", sessionId: "" }), makeMember("fe")]);
    const remote = { connection: "offline", pending: 1, queued: 0, running: 0, approval: 0, approvalIds: [], version: 2, stale: true };
    h.change({ type: "member-status", sessionId: "", agentId: "agt_peer_a", role: "worker", state: { status: "idle", remote } } as SpaceChange);
    const members = h.store.getState().detail?.members ?? [];
    expect(members.find((m) => m.agentId === "agt_peer_a")?.remote).toEqual(remote);
    expect(members.find((m) => m.agentId === "agt_peer_b")?.remote).toBeUndefined();
    expect(members.find((m) => m.agentId === "fe")?.status).toBe("idle");
    // 没带 agentId 的空串会话号不匹配任何远程成员。
    h.change({ type: "member-status", sessionId: "", role: "worker", state: { status: "error" } } as SpaceChange);
    expect((h.store.getState().detail?.members ?? []).some((m) => m.status === "error")).toBe(false);
  });

  it("keep-suggested：记进 keepSuggested 和 everSuggestedKeep，重复不重复记", async () => {
    const h = harness();
    await ready(h);
    h.change({ type: "keep-suggested", agentId: "fe" });
    h.change({ type: "keep-suggested", agentId: "fe" });
    const state = h.store.getState();
    expect(state.detail?.space.keepSuggested).toEqual(["fe"]);
    expect(state.everSuggestedKeep).toEqual(["fe"]);
  });

  it("订阅变化：状态改订阅、提议按 id 放进去、回复阶段记进 replyStages", async () => {
    const sub = { id: "s1", status: "active" } as unknown as SubscriptionView;
    const h = harness({ subscriptions: vi.fn(async () => [sub]) });
    await ready(h);
    h.change({ type: "subscription", change: { type: "status", subscriptionId: "s1", status: "paused" } } as unknown as SpaceChange);
    const subs = h.store.getState().subscriptions;
    expect(subs.status === "ready" && subs.value[0]?.status).toBe("paused");
    const proposal = { id: "p1", status: "pending" } as unknown as SubscriptionProposal;
    h.change({ type: "subscription", change: { type: "proposed", proposal } } as SpaceChange);
    h.change({ type: "subscription", change: { type: "proposed", proposal } } as SpaceChange);
    const proposals = h.store.getState().proposals;
    expect(proposals.status === "ready" && proposals.value).toHaveLength(1);
    h.change({ type: "subscription", change: { type: "reply", subscriptionId: "s1", eventId: "e1", stage: "reply-failed", error: "发不出去" } } as SpaceChange);
    expect(h.store.getState().replyStages.get("e1")).toEqual({ stage: "reply-failed", error: "发不出去" });
  });

  it("patch 直接改状态", async () => {
    const h = harness();
    await ready(h);
    h.store.patch((m) => ({ ...m, everSuggestedKeep: ["x"] }));
    expect(h.store.getState().everSuggestedKeep).toEqual(["x"]);
  });
});

describe("loadEarlier 翻页", () => {
  const mk = (n: number) => Array.from({ length: n }, () => makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }));

  it("用 nextBefore 当 before 取更早一页，接在前面，更新 nextBefore；翻完后不再取", async () => {
    const recent = mk(2);
    const older = mk(2).map((e, i) => ({ ...e, seq: -(i + 1) - 100, id: `old${i}` }));
    const messages = vi.fn(async (_id: string, query: { before?: number }): Promise<SpaceMessagePage> =>
      query.before === undefined ? { entries: recent, nextBefore: recent[0]!.seq } : { entries: older });
    const h = harness({ messages });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    expect(h.store.getState().nextBefore).toBe(recent[0]!.seq);
    expect(await h.store.loadEarlier()).toBe(true);
    expect(messages).toHaveBeenLastCalledWith("spc_test", { before: recent[0]!.seq, limit: MESSAGE_PAGE_SIZE });
    const state = h.store.getState();
    expect(state.earlierLoading).toBe(false);
    expect(state.nextBefore).toBeUndefined();
    expect(state.messages.status === "ready" && state.messages.value.map((e) => e.id)).toEqual(["old1", "old0", ...recent.map((e) => e.id)]);
    expect(await h.store.loadEarlier()).toBe(false);
    expect(messages).toHaveBeenCalledTimes(2);
  });

  it("翻页进行中重复触发被忽略；失败时只关掉 loading，不丢已有消息", async () => {
    const recent = mk(1);
    const page = deferred<SpaceMessagePage>();
    const messages = vi.fn((_id: string, query: { before?: number }) =>
      query.before === undefined ? Promise.resolve({ entries: recent, nextBefore: 5 }) : page.promise);
    const h = harness({ messages });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    const first = h.store.loadEarlier();
    expect(h.store.getState().earlierLoading).toBe(true);
    await h.store.loadEarlier();
    expect(messages).toHaveBeenCalledTimes(2);
    page.reject(new Error("x"));
    expect(await first).toBe(false);
    expect(h.store.getState().earlierLoading).toBe(false);
    expect(h.store.getState().nextBefore).toBe(5);
    const value = h.store.getState().messages;
    expect(value.status === "ready" && value.value).toHaveLength(1);
  });

  it("消息没读到时不翻页", async () => {
    const h = harness();
    h.open();
    await h.store.loadEarlier();
    expect(h.api.messages).not.toHaveBeenCalled();
  });
});

describe("retry", () => {
  it("读取失败后重试：退订再订阅、回到 loading、保留 everSuggestedKeep，新现状到了恢复", async () => {
    const h = harness();
    h.open();
    h.handlers().onSnapshot({ ...makeDetail([]), space: { ...makeDetail([]).space, keepSuggested: ["fe"] } });
    await flush();
    const first = h.handlers();
    first.onError?.(new Error("忽略"));
    h.store.retry();
    expect(h.unsub).toHaveBeenCalledTimes(1);
    expect(h.observe).toHaveBeenCalledTimes(2);
    expect(h.store.getState()).toMatchObject({ phase: "loading", detail: null });
    expect(h.store.getState().everSuggestedKeep).toEqual(["fe"]);
    h.handlers().onSnapshot(makeDetail([makeMember("be")]));
    await flush();
    expect(h.store.getState().phase).toBe("ready");
  });

  it("error 状态下重试成功", async () => {
    const h = harness();
    h.open();
    h.handlers().onError?.(new Error("连不上"));
    expect(h.store.getState().phase).toBe("error");
    h.store.retry();
    expect(h.store.getState().phase).toBe("loading");
    expect(h.store.getState().message).toBeUndefined();
    h.handlers().onSnapshot(makeDetail([]));
    expect(h.store.getState().phase).toBe("ready");
    expect(h.store.getState().message).toBeUndefined();
  });

  it("重试后，旧一轮还没回来的旁路结果被丢弃", async () => {
    const old = deferred<BoardSnapshot>();
    const h = harness({ board: vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ ...emptyBoard(9) }) });
    h.open();
    h.handlers().onSnapshot(makeDetail([]));
    h.store.retry();
    h.handlers().onSnapshot(makeDetail([]));
    await flush();
    old.resolve(emptyBoard(1));
    await flush();
    const board = h.store.getState().board;
    expect(board.status === "ready" && board.value.version).toBe(9);
  });
});
