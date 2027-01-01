import type {
  BoardChange, BoardSnapshot, SpaceChange, SpaceDetail, SpaceLibraryEntry, SpaceMemberView, SpaceMessageIndexEntry, SpaceMessagePage,
  SubscriptionChange, SubscriptionProposal, SubscriptionStatus, SubscriptionView, Unsubscribe, ExternalEventStage,
} from "@actspace/shared";
import { getSpaceBoard, listSpaceLibrary, listSpaceMessages, observeSpace } from "../../../api/spaces";
import { listSubscriptionProposals, listSubscriptions } from "../../../api/subscriptions";
import type { SpaceWatchHandlers } from "../../../api/space-call";

/**
 * 一个 Space 被打开时的全部实时数据：详情（成员状态由后端算好）、看板、消息流水、库、订阅、订阅提议。
 * 先拿现状，之后推送按 id / 顺序号幂等合并（推送可能和现状重复）；窗口里只有这一份，标签、右栏、输入区共用。
 * 工作量只和新来的事件数有关，和对话多长无关：消息只取最近一页，更早的按需翻页。
 */

export const MESSAGE_PAGE_SIZE = 80;

export type Part<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly value: T };

export type ReplyStage = { readonly stage: Extract<ExternalEventStage, "reply-pending" | "replied" | "reply-failed">; readonly error?: string };

export type SpaceModel = {
  /** `missing`：Space 已被删（或 id 不存在）。 */
  readonly phase: "loading" | "ready" | "error" | "missing";
  readonly message?: string;
  readonly detail: SpaceDetail | null;
  readonly board: Part<BoardSnapshot>;
  /** 按顺序号从小到大，只含最近几页。 */
  readonly messages: Part<readonly SpaceMessageIndexEntry[]>;
  /** 还有更早的流水时给，翻页用它当 `before`。 */
  readonly nextBefore: number | undefined;
  readonly earlierLoading: boolean;
  readonly library: Part<readonly SpaceLibraryEntry[]>;
  readonly subscriptions: Part<readonly SubscriptionView[]>;
  readonly proposals: Part<readonly SubscriptionProposal[]>;
  /** eventId → 对外回复的阶段（实时推过来的；没有记录按「已发」）。 */
  readonly replyStages: ReadonlyMap<string, ReplyStage>;
  /** 这次打开期间被提议过留下的局部 Agent（提议后用户处理了，卡片要还原成「已留下」「已不用」）。 */
  readonly everSuggestedKeep: readonly string[];
  /** 本次打开期间实时到的流水 id：这些行才播入场动画。 */
  readonly liveIds: ReadonlySet<string>;
};

export type SpaceLiveEvent =
  | { readonly type: "library-changed" }
  | { readonly type: "message"; readonly entry: SpaceMessageIndexEntry }
  | { readonly type: "member-joined"; readonly member: SpaceMemberView }
  | { readonly type: "board"; readonly change: BoardChange };

export type SpaceStoreApi = {
  readonly observe: (spaceId: string, handlers: SpaceWatchHandlers<SpaceDetail | null, SpaceChange>) => Unsubscribe;
  readonly board: (spaceId: string) => Promise<BoardSnapshot>;
  readonly messages: (spaceId: string, query: { before?: number; limit?: number }) => Promise<SpaceMessagePage>;
  readonly library: (spaceId: string) => Promise<SpaceLibraryEntry[]>;
  readonly subscriptions: (spaceId: string) => Promise<SubscriptionView[]>;
  readonly proposals: (spaceId: string) => Promise<SubscriptionProposal[]>;
};

export const defaultSpaceStoreApi: SpaceStoreApi = {
  observe: observeSpace,
  board: getSpaceBoard,
  messages: listSpaceMessages,
  library: listSpaceLibrary,
  subscriptions: listSubscriptions,
  proposals: listSubscriptionProposals,
};

const LOADING: Part<never> = { status: "loading" };
const failure = (error: unknown): { status: "error"; message: string } => ({
  status: "error",
  message: error instanceof Error && error.message.trim() ? error.message : "请稍后重试。",
});

// ---------- 纯合并函数（测试直接用） ----------

/** 按顺序号插入一条流水；已有则原样返回（幂等）。 */
export function mergeMessage(list: readonly SpaceMessageIndexEntry[], entry: SpaceMessageIndexEntry): readonly SpaceMessageIndexEntry[] {
  if (list.some((item) => item.seq === entry.seq || item.id === entry.id)) return list;
  const next = [...list, entry];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

/** 更早的一页接在前面，按顺序号去重。 */
export function prependPage(list: readonly SpaceMessageIndexEntry[], page: readonly SpaceMessageIndexEntry[]): readonly SpaceMessageIndexEntry[] {
  const seen = new Set(list.map((item) => item.seq));
  const older = page.filter((item) => !seen.has(item.seq));
  return older.length === 0 ? list : [...older, ...list].sort((a, b) => a.seq - b.seq);
}

function upsertById<T extends { readonly id: string }>(list: readonly T[], item: T): readonly T[] {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index < 0) return [...list, item];
  const next = list.slice();
  next[index] = item;
  return next;
}

/** 合并一条看板变化。顺序号不大于现状版本的是重复推送，直接忽略。 */
export function applyBoardChange(board: BoardSnapshot, change: BoardChange): BoardSnapshot {
  if (change.seq <= board.version) return board;
  switch (change.type) {
    case "task-added":
    case "task-updated":
      return { ...board, version: change.seq, tasks: upsertById(board.tasks, change.task) };
    case "tasks-planned":
      return { ...board, version: change.seq, tasks: [...board.tasks, ...change.tasks] };
    case "tasks-cancelled": {
      // 和看板服务折叠这一行的方式一样：列出的都取消，备注只写在被取消的那一条上。
      const ids = new Set(change.taskIds);
      const tasks = board.tasks.map((task) => !ids.has(task.id) ? task : {
        ...task, status: "cancelled" as const, updatedAt: change.at,
        ...(task.id === change.taskId && change.note !== undefined ? { note: change.note } : {}),
      });
      return { ...board, version: change.seq, tasks };
    }
    case "notice-added":
    case "notice-withdrawn":
      return { ...board, version: change.seq, notices: upsertById(board.notices, change.notice) };
  }
}

function applyMemberStatus(detail: SpaceDetail, change: Extract<SpaceChange, { type: "member-status" }>): SpaceDetail {
  if (change.role === "coordinator") return { ...detail, coordinator: { ...detail.coordinator, ...change.state } };
  const members = detail.members.map((member) => {
    // 远程成员的 sessionId 是空串，不能拿它对会话；按 agentId 认，没有 agentId 才按非空的会话编号。
    const same = change.agentId !== undefined ? member.agentId === change.agentId : member.sessionId !== "" && member.sessionId === change.sessionId;
    if (!same) return member;
    // 推送只带状态；pendingInbox 缺省表示没有，要清掉旧值。远程成员的连接和计数（remote）整份换。
    const { pendingInbox: _drop, ...rest } = member;
    return {
      ...rest, status: change.state.status,
      ...(change.state.pendingInbox !== undefined ? { pendingInbox: change.state.pendingInbox } : {}),
      ...(change.state.remote !== undefined ? { remote: change.state.remote } : {}),
    } as SpaceMemberView;
  });
  return { ...detail, members };
}

function applySubscriptionStatus(list: readonly SubscriptionView[], id: string, status: SubscriptionStatus): readonly SubscriptionView[] {
  return list.map((item) => (item.id === id ? { ...item, status } : item));
}

// ---------- 仓库 ----------

export type SpaceStore = {
  getState(): SpaceModel;
  subscribe(listener: () => void): () => void;
  /** 实时事件（星点飞行、自动开标签用）；不进状态。 */
  onLive(listener: (event: SpaceLiveEvent) => void): () => void;
  /** 全部重读（读取失败后的「重试」）。 */
  retry(): void;
  /** 读更早的一页流水。并进来了返回 true；没有更早的、正在读、读失败返回 false。 */
  loadEarlier(): Promise<boolean>;
  reloadBoard(): void;
  reloadLibrary(): void;
  reloadSubscriptions(): void;
  reloadProposals(): void;
  /** 订阅表单保存成功后用：把一条订阅（或提议的处理结果）直接放进状态，不等推送。 */
  patch(update: (model: SpaceModel) => SpaceModel): void;
};

const initialModel = (): SpaceModel => ({
  phase: "loading", detail: null, board: LOADING, messages: LOADING, nextBefore: undefined, earlierLoading: false,
  library: LOADING, subscriptions: LOADING, proposals: LOADING, replyStages: new Map(), everSuggestedKeep: [], liveIds: new Set(),
});

export function createSpaceStore(spaceId: string, api: SpaceStoreApi = defaultSpaceStoreApi): SpaceStore {
  let model: SpaceModel = initialModel();
  const listeners = new Set<() => void>();
  const liveListeners = new Set<(event: SpaceLiveEvent) => void>();
  let stop: Unsubscribe | null = null;
  // 现状回来之前到的看板变化先攒着，现状到了按顺序号补（顺序号不大于现状的会被忽略）。
  let pendingBoard: BoardChange[] = [];
  // 流水现状回来之前到的流水：现状回来时一起并入（不算实时）。
  const pendingMessages: SpaceMessageIndexEntry[] = [];
  let sideEpoch = 0;

  const set = (next: SpaceModel) => {
    model = next;
    for (const listener of listeners) listener();
  };
  const emit = (event: SpaceLiveEvent) => { for (const listener of liveListeners) listener(event); };
  const patchModel = (update: (current: SpaceModel) => SpaceModel) => set(update(model));

  /** 一个旁路数据的读取：失败只影响它自己那一块。epoch 变了（重新订阅）的结果丢弃。 */
  const loadPart = <T,>(read: () => Promise<T>, apply: (part: Part<T>) => void): void => {
    const mine = sideEpoch;
    read().then(
      (value) => { if (mine === sideEpoch) apply({ status: "ready", value }); },
      (error: unknown) => { if (mine === sideEpoch) apply(failure(error)); },
    );
  };
  const loadBoard = () => loadPart(() => api.board(spaceId), (part) => {
    if (part.status === "ready") {
      const board = pendingBoard.reduce(applyBoardChange, part.value);
      pendingBoard = [];
      patchModel((m) => ({ ...m, board: { status: "ready", value: board } }));
    } else patchModel((m) => ({ ...m, board: part }));
  });
  const loadMessages = () => loadPart(() => api.messages(spaceId, { limit: MESSAGE_PAGE_SIZE }), (part) => {
    if (part.status === "ready") {
      const current = model.messages.status === "ready" ? model.messages.value : [];
      // 现状到来前已经被推送塞进来的流水保留（按顺序号去重）。
      const merged = [...part.value.entries, ...pendingMessages].reduce(mergeMessage, current);
      pendingMessages.length = 0;
      patchModel((m) => ({ ...m, messages: { status: "ready", value: merged }, nextBefore: part.value.nextBefore }));
    } else patchModel((m) => ({ ...m, messages: part }));
  });
  // 库会连着读几次（进标签、新交付）：只认最后一次发出的读取，旧的慢结果不覆盖新的。
  let libraryRequest = 0;
  const loadLibrary = () => {
    const request = ++libraryRequest;
    loadPart(() => api.library(spaceId), (part) => { if (request === libraryRequest) patchModel((m) => ({ ...m, library: part })); });
  };
  // 只采用最后一次读取，期间每个订阅只保留最新的推送状态，避免旧快照覆盖刚收到的事件。
  let pendingStatuses: Map<string, SubscriptionStatus> | undefined;
  const loadSubscriptions = (silent = false) => {
    const pending = new Map<string, SubscriptionStatus>();
    pendingStatuses = pending;
    loadPart(() => api.subscriptions(spaceId), (part) => {
      if (pendingStatuses !== pending) return;
      pendingStatuses = undefined;
      if (part.status !== "ready") {
        if (!silent || model.subscriptions.status !== "ready") patchModel((m) => ({ ...m, subscriptions: part }));
        return;
      }
      let justConnected = false;
      const value = pending.size === 0 ? part.value : part.value.map((item) => {
        const status = pending.get(item.id);
        if (item.status.state !== "connected" && status?.state === "connected") justConnected = true;
        return status ? { ...item, status } : item;
      });
      patchModel((m) => ({ ...m, subscriptions: { status: "ready", value } }));
      // 列表返回前就连上的来源还需要补读一次地址。
      if (justConnected) loadSubscriptions(true);
    });
  };
  const loadProposals = () => loadPart(() => api.proposals(spaceId), (part) => patchModel((m) => ({ ...m, proposals: part })));
  const loadSide = () => { sideEpoch += 1; loadBoard(); loadMessages(); loadLibrary(); loadSubscriptions(); loadProposals(); };

  const onChange = (change: SpaceChange) => {
    switch (change.type) {
      case "space-changed":
        if (model.detail) patchModel((m) => ({ ...m, detail: m.detail ? { ...m.detail, space: change.space } : m.detail }));
        return;
      case "members-changed": {
        if (!model.detail) return;
        const known = new Set(model.detail.members.map((member) => member.agentId));
        const joined = change.members.filter((member) => !known.has(member.agentId));
        patchModel((m) => ({ ...m, detail: m.detail ? { ...m.detail, members: change.members } : m.detail }));
        for (const member of joined) emit({ type: "member-joined", member });
        return;
      }
      case "member-status":
        if (model.detail) patchModel((m) => ({ ...m, detail: m.detail ? applyMemberStatus(m.detail, change) : m.detail }));
        return;
      case "library-changed":
        emit(change);
        return;
      case "board-changed": {
        if (model.board.status !== "ready") { pendingBoard.push(change.change); return; }
        const next = applyBoardChange(model.board.value, change.change);
        if (next !== model.board.value) {
          patchModel((m) => ({ ...m, board: { status: "ready", value: next } }));
          emit({ type: "board", change: change.change });
        }
        return;
      }
      case "message": {
        const entry = change.entry;
        if (model.messages.status !== "ready") {
          // 现状还没回来：先放着，现状到了一起并入，不当作新消息（打开时取到的不飞）。
          pendingMessages.push(entry);
          return;
        }
        const next = mergeMessage(model.messages.value, entry);
        if (next === model.messages.value) return;
        const liveIds = new Set(model.liveIds).add(entry.id);
        patchModel((m) => ({ ...m, messages: { status: "ready", value: next }, liveIds }));
        emit({ type: "message", entry });
        return;
      }
      case "subscription":
        applySubscriptionChange(change.change);
        return;
      case "keep-suggested": {
        if (!model.detail) return;
        const record = model.detail.space;
        const suggested = record.keepSuggested ?? [];
        const ever = model.everSuggestedKeep.includes(change.agentId) ? model.everSuggestedKeep : [...model.everSuggestedKeep, change.agentId];
        patchModel((m) => ({
          ...m,
          everSuggestedKeep: ever,
          detail: m.detail ? { ...m.detail, space: suggested.includes(change.agentId) ? record : { ...record, keepSuggested: [...suggested, change.agentId] } } : m.detail,
        }));
        return;
      }
    }
  };
  const applySubscriptionChange = (change: SubscriptionChange) => {
    switch (change.type) {
      case "list-changed":
        loadSubscriptions(true);
        return;
      case "status":
        pendingStatuses?.set(change.subscriptionId, change.status);
        if (model.subscriptions.status === "ready") {
          const before = model.subscriptions.value.find((item) => item.id === change.subscriptionId);
          const value = applySubscriptionStatus(model.subscriptions.value, change.subscriptionId, change.status);
          patchModel((m) => ({ ...m, subscriptions: { status: "ready", value } }));
          // 刚连上：来源这时才分配本机地址（webhook 的 endpoint），状态推送里没有它，重读一次列表。
          if (!pendingStatuses && before?.status.state !== "connected" && change.status.state === "connected") loadSubscriptions(true);
        }
        return;
      case "proposed":
        if (model.proposals.status === "ready") {
          const value = upsertById(model.proposals.value, change.proposal);
          patchModel((m) => ({ ...m, proposals: { status: "ready", value } }));
        }
        return;
      case "reply": {
        const stages = new Map(model.replyStages);
        stages.set(change.eventId, { stage: change.stage, ...(change.error ? { error: change.error } : {}) });
        patchModel((m) => ({ ...m, replyStages: stages }));
        return;
      }
    }
  };

  const start = () => {
    pendingBoard = [];
    pendingMessages.length = 0;
    stop = api.observe(spaceId, {
      onSnapshot: (snapshot) => {
        if (snapshot === null) {
          set({ ...model, phase: "missing", detail: null });
          return;
        }
        const suggested = snapshot.space.keepSuggested ?? [];
        const ever = [...new Set([...model.everSuggestedKeep, ...suggested])];
        const { message: _message, ...rest } = model;
        set({ ...rest, phase: "ready", detail: snapshot, everSuggestedKeep: ever });
        loadSide();
      },
      onChange,
      // 已经有现状时订阅仍在、Host 起来后会重读，不打断界面；还没有现状才算读取失败。
      onError: (error) => { if (!model.detail) set({ ...model, phase: "error", message: failure(error).message }); },
    });
  };

  return {
    getState: () => model,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && stop === null) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stop) {
          stop();
          stop = null;
          sideEpoch += 1;
          model = initialModel();
        }
      };
    },
    onLive(listener) {
      liveListeners.add(listener);
      return () => { liveListeners.delete(listener); };
    },
    retry() {
      if (!stop) return;
      stop();
      model = { ...initialModel(), everSuggestedKeep: model.everSuggestedKeep };
      for (const listener of listeners) listener();
      start();
    },
    async loadEarlier() {
      if (model.earlierLoading || model.nextBefore === undefined || model.messages.status !== "ready") return false;
      const before = model.nextBefore;
      patchModel((m) => ({ ...m, earlierLoading: true }));
      try {
        const page = await api.messages(spaceId, { before, limit: MESSAGE_PAGE_SIZE });
        patchModel((m) => ({
          ...m, earlierLoading: false, nextBefore: page.nextBefore,
          messages: m.messages.status === "ready" ? { status: "ready", value: prependPage(m.messages.value, page.entries) } : m.messages,
        }));
        return true;
      } catch {
        patchModel((m) => ({ ...m, earlierLoading: false }));
        return false;
      }
    },
    reloadBoard: () => loadBoard(),
    reloadLibrary: () => loadLibrary(),
    reloadSubscriptions: () => loadSubscriptions(),
    reloadProposals: () => loadProposals(),
    patch: patchModel,
  };
}
