import {
  SpaceMessageCounter,
  SpaceServiceError,
  assembleSpaceStats,
  type SpaceUsageStats,
  type AgentRecord,
  type AgentEngine,
  type ChannelInput,
  type ChannelView,
  type SourceDefinition,
  type SourceField,
  type SpaceDetail,
  type SpaceJsonValue,
  type SpaceMessagePage,
  type SubscriptionInput,
  type SubscriptionPatch,
  type SubscriptionView,
} from "@actspace/shared";
import { emitSessionResync, type MockClock } from "./clock";
import type { MockHandlers } from "./handlers";
import { mockCall, mockSpaceStoreOf, MOCK_SOURCE_DEFINITIONS, type MockSpace, type MockSpaceStore } from "./space-store";

const iso = (): string => new Date().toISOString();
const DEFAULT_PAGE = 50;

function randomHex(bytes: number): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

function sourceOf(kind: string): SourceDefinition {
  const source = MOCK_SOURCE_DEFINITIONS.find((item) => item.kind === kind);
  if (!source) throw new SpaceServiceError("SOURCE_UNKNOWN", `没有这个来源：${kind}。`);
  return source;
}

/** 来源里有「留空时系统生成」的密钥字段（只看过滤条件那一侧，订阅自己的密钥）。 */
function generatesSecret(source: SourceDefinition): boolean {
  return source.configSchema.filter.some((field: SourceField) => field.type === "secret" && field.generate === true);
}

const emptyUsage = (spaceId: string): SpaceUsageStats => ({ spaceId, sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } });

/** 打开「部分未知」：第一条有请求的会话和第一个模型里各有几次请求缺定价（花费不含它们）。 */
function withUnknownCost(usage: SpaceUsageStats, on: boolean): SpaceUsageStats {
  if (!on) return usage;
  const index = usage.sessions.findIndex((item) => item.usage.requestCount > 2);
  return {
    ...usage,
    sessions: usage.sessions.map((item, at) => (at === index ? { ...item, usage: { ...item.usage, unknownCostRequestCount: 2 } } : item)),
    models: usage.models.map((item, at) => (at === 0 ? { ...item, unknownCostRequestCount: 2 } : item)),
  };
}

function requireName(name: string | undefined, what: string): string {
  const trimmed = name?.trim();
  if (!trimmed) throw new SpaceServiceError("INVALID_ARGUMENT", `${what}的名字不能为空。`);
  return trimmed;
}

/** 渠道类来源 = 账号字段表不空（V1-07 第 2 节）。 */
const isChannelSource = (source: SourceDefinition): boolean => source.configSchema.account.length > 0;
const CHANNEL_ONLY = "飞书、邮件、GitHub 由用户在 设置 › 渠道 里接入，Space 里只能建定时和 Webhook。";

const FAKE_GROUPS: readonly { readonly key: string; readonly label: string }[] = [
  { key: "oc_7a1f", label: "产品讨论群" },
  { key: "oc_93c2", label: "客服值班" },
  { key: "oc_b510", label: "前端小分队" },
];

/** 自动名字（C6）：「{来源名} · {标识}」；`nameFrom` 字段名以 id 结尾的（飞书的 appId）取前 8 位，其余取全值。 */
function autoChannelName(source: SourceDefinition, config: Readonly<Record<string, SpaceJsonValue>>): string {
  const raw = source.channel ? config[source.channel.nameFrom] : undefined;
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return source.displayName;
  return `${source.displayName} · ${source.channel && /id$/i.test(source.channel.nameFrom) ? value.slice(0, 8) : value}`;
}

const listOfStrings = (value: SpaceJsonValue | undefined): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** 名册、Space、订阅三个域的 mock：数据在 `MockSpaceStore`，行为和后端一致（错误码、归档只读、推送只发给订阅方）。 */
export function createSpaceMock(clock: MockClock): Pick<MockHandlers, "agents" | "engines" | "spaces" | "subscriptions"> {
  const store = mockSpaceStoreOf(clock);
  const { db } = clock;

  // ---------- 订阅的内部操作 ----------
  const viewOf = (space: MockSpace, id: string): SubscriptionView => {
    const view = space.subscriptions.find((item) => item.id === id);
    if (!view) throw new SpaceServiceError("NOT_FOUND", `没有这个订阅：${id}。`);
    return view;
  };
  // webhook 订阅启用后才有本机地址：端口第一次分配后不变，路径是 48 位随机十六进制（和真实来源一致）。
  const webhookPaths = new Map<string, string>();
  const withEndpoint = (view: SubscriptionView): SubscriptionView => {
    const { endpoint: _drop, ...rest } = view;
    if (view.source !== "webhook" || !view.enabled) return rest;
    const path = webhookPaths.get(view.id) ?? `/webhook/${randomHex(24)}`;
    webhookPaths.set(view.id, path);
    return { ...rest, endpoint: `http://127.0.0.1:4318${path}` };
  };
  const replaceSubscription = (space: MockSpace, next: SubscriptionView): void => {
    space.subscriptions = space.subscriptions.map((item) => (item.id === next.id ? next : item));
  };
  const rejectManaged = (view: SubscriptionView): void => {
    if (!view.managedBy) return;
    const channel = store.channels.find((item) => item.id === view.managedBy);
    throw new SpaceServiceError("CONFLICT", `这条订阅由渠道「${channel?.name ?? view.name}」管理，去 设置 › 渠道 里改。`);
  };
  const createSubscription = (space: MockSpace, input: SubscriptionInput) => {
    const source = sourceOf(input.source);
    const name = requireName(input.name, "订阅");
    if (isChannelSource(source)) throw new SpaceServiceError("INVALID_ARGUMENT", CHANNEL_ONLY);
    const generated = generatesSecret(source) && !input.secret ? randomHex(32) : undefined;
    const enabled = input.enabled ?? true;
    const view: SubscriptionView = {
      id: store.nextId("sub"), spaceId: space.record.id, name, source: input.source,
      filter: input.filter ?? {}, replyAllowed: input.replyAllowed ?? false, enabled,
      hasSecret: Boolean(input.secret) || generated !== undefined, createdAt: iso(), createdBy: input.createdBy ?? "user",
      status: enabled ? { state: "connected" } : { state: "disabled" },
    };
    const stored = withEndpoint(view);
    space.subscriptions = [...space.subscriptions, stored];
    return store.savedSubscription(stored, generated);
  };
  const updateSubscription = (space: MockSpace, id: string, patch: SubscriptionPatch) => {
    const view = viewOf(space, id);
    const source = sourceOf(view.source);
    rejectManaged(view);
    // 密钥：不给 = 保持；给空串 = 重新生成（有 generate 的来源）或清掉。
    let generated: string | undefined;
    let hasSecret = view.hasSecret;
    if (patch.secret !== undefined) {
      if (patch.secret === "") {
        generated = generatesSecret(source) ? randomHex(32) : undefined;
        hasSecret = generated !== undefined;
      } else hasSecret = true;
    }
    const enabled = patch.enabled ?? view.enabled;
    const status = enabled === view.enabled ? view.status : enabled ? { state: "connected" as const } : { state: "disabled" as const };
    const next: SubscriptionView = withEndpoint({
      ...view,
      ...(patch.name !== undefined ? { name: requireName(patch.name, "订阅") } : {}),
      ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
      ...(patch.replyAllowed !== undefined ? { replyAllowed: patch.replyAllowed } : {}),
      enabled, hasSecret, status,
    });
    replaceSubscription(space, next);
    if (status !== view.status) store.pushSpace(space.record.id, { type: "subscription", change: { type: "status", subscriptionId: id, status } });
    return store.savedSubscription(next, generated);
  };

  // ---------- 渠道（V1-07）：保存后为每个目标 Space 维护一条托管订阅 ----------
  const managedFilter = (channel: Omit<ChannelView, "status">, source: SourceDefinition, targetSpaceId: string): Record<string, SpaceJsonValue> | null => {
    const route = source.channel?.route;
    const base: Record<string, SpaceJsonValue> = { ...channel.filter };
    if (!route) return targetSpaceId === channel.spaceId ? base : null;
    const routed = Object.entries(channel.routes).filter(([, spaceId]) => spaceId === targetSpaceId).map(([key]) => key);
    if (targetSpaceId !== channel.spaceId) return routed.length > 0 ? { ...base, [route.field]: routed } : null;
    const routedAway = Object.keys(channel.routes);
    if (route.targets === "source") return routedAway.length > 0 ? { ...base, excludeChats: routedAway } : base;
    // 按仓库：默认 Space 收没被指定走的仓库；都走了就不建。
    const rest = listOfStrings(base[route.field]).filter((repo) => !routedAway.includes(repo));
    return rest.length > 0 ? { ...base, [route.field]: rest } : null;
  };
  const syncManaged = (channel: Omit<ChannelView, "status">): void => {
    const source = sourceOf(channel.kind);
    for (const space of store.spaces.values()) {
      const wanted = space.record.state === "active" ? managedFilter(channel, source, space.record.id) : null;
      const prior = space.subscriptions.find((item) => item.managedBy === channel.id);
      if (!wanted) {
        if (prior) space.subscriptions = space.subscriptions.filter((item) => item.id !== prior.id);
        continue;
      }
      const next: SubscriptionView = {
        id: prior?.id ?? store.nextId("sub"), spaceId: space.record.id, name: channel.name, source: channel.kind, account: channel.id,
        filter: wanted, replyAllowed: channel.replyAllowed, enabled: true, hasSecret: false,
        createdAt: prior?.createdAt ?? iso(), createdBy: "user", managedBy: channel.id,
        status: prior?.status ?? { state: "connected" },
      };
      space.subscriptions = prior ? space.subscriptions.map((item) => (item.id === prior.id ? next : item)) : [...space.subscriptions, next];
    }
  };
  const forgetSpaceInChannels = (spaceId: string): void => {
    store.channels = store.channels.map((channel) => {
      const routes = Object.fromEntries(Object.entries(channel.routes).filter(([, target]) => target !== spaceId));
      const { spaceId: current, ...rest } = channel;
      return current === spaceId ? { ...rest, routes } : { ...channel, routes };
    });
    for (const channel of store.channels) syncManaged(channel);
  };

  // 外部引擎的本机状态：`&codex=missing`、`&claude=missing` 模拟没装；`&codexModels=fail` 模拟读不到模型列表。
  const query = () => (typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search));
  const selected = new Set<AgentEngine>();
  const missingEngine = (engine: AgentEngine) => !selected.has(engine) && query().get(engine === "codex" ? "codex" : "claude") === "missing";
  const pathState = (engine: AgentEngine) => {
    const name = engine === "codex" ? "codex" : "claude";
    if (missingEngine(engine)) return { custom: false, reason: "未找到可用的命令。" };
    const custom = selected.has(engine);
    return { custom, path: (custom ? "/opt/custom/bin/" : "/usr/local/bin/") + name };
  };
  const CLAUDE_MODELS = [["opus", "Opus 5.5"], ["fable", "Fable 5.2"], ["sonnet", "Sonnet 5.5"], ["haiku", "Haiku 5.5"]]
    .map(([id, label]) => ({ id, label, efforts: ["low", "medium", "high", "xhigh", "max"] }));
  const CODEX_MODELS = [
    { id: "gpt-6.1-sol", label: "gpt-6.1-sol", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium" },
    { id: "gpt-6.1-mini", label: "gpt-6.1-mini", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  ];

  return {
    engines: {
      getPath: async engine => pathState(engine),
      selectPath: async engine => {
        selected.add(engine);
        return { state: pathState(engine) };
      },
      resetPath: async engine => {
        selected.delete(engine);
        return pathState(engine);
      },
      detect: async ({ engine }) => {
        const missing = missingEngine(engine);
        return missing ? { available: false } : { available: true };
      },
      models: async ({ engine }) => {
        const params = query();
        if (missingEngine(engine)) return [];
        if (engine === "codex") return params.get("codexModels") === "fail" ? [] : CODEX_MODELS;
        return CLAUDE_MODELS;
      },
    },
    agents: {
      list: async (input = {}) => mockCall(() => (input.scope === "all" ? [...store.agents.values()] : store.globalAgents())),
      get: async (agentId) => mockCall(() => store.agents.get(agentId) ?? null),
      detail: async (agentId) => mockCall(() => {
        const agent = store.agents.get(agentId);
        return agent ? store.agentDetail(agent) : null;
      }),
      create: async (input) => mockCall(() => {
        const agent: AgentRecord = {
          schemaVersion: 1, id: store.nextId("agt"), name: requireName(input.name, "Agent"), description: input.description?.trim() ?? "",
          avatar: input.avatar ?? 1, model: input.model ?? null, scope: "global", origin: "user", createdAt: iso(),
        };
        store.agents.set(agent.id, agent);
        store.pushAgents({ type: "added", agent });
        return agent;
      }),
      update: async ({ agentId, patch }) => mockCall(() => {
        const prior = store.requireAgent(agentId);
        const next: AgentRecord = {
          ...prior,
          ...(patch.name !== undefined ? { name: requireName(patch.name, "Agent") } : {}),
          ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
          ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.engineModel !== undefined ? { engineModel: patch.engineModel } : {}),
        };
        store.agents.set(agentId, next);
        store.pushAgents({ type: "updated", agent: next });
        return next;
      }),
      promote: async ({ agentId, name }) => mockCall(() => {
        const prior = store.requireAgent(agentId);
        if (typeof prior.scope === "object" && "space" in prior.scope) {
          const space = store.spaces.get(prior.scope.space);
          if (!space) throw new SpaceServiceError("NOT_FOUND", `它所在的 Space 已经删除：${prior.scope.space}。`);
          if (space.record.state === "archived") throw new SpaceServiceError("ARCHIVED", "这个 Space 已归档，取回后才能留下它的成员。");
        }
        const trimmed = name?.trim();
        const next: AgentRecord = { ...prior, scope: "global", ...(trimmed ? { name: trimmed } : {}), ...(prior.scope !== "global" ? { promotedAt: iso() } : {}) };
        store.agents.set(agentId, next);
        store.pushAgents({ type: "promoted", agent: next });
        // 「留下」处理掉了这条提议：和后端一样从各 Space 的待处理里去掉。
        for (const space of store.spaces.values()) {
          if (space.record.keepSuggested?.includes(agentId)) {
            store.replaceRecord(space, { keepSuggested: space.record.keepSuggested.filter((id) => id !== agentId) });
          }
        }
        return next;
      }),
      previewDelete: async (agentId) => mockCall(() => {
        const agent = store.requireAgent(agentId);
        return { spaces: store.agentDetail(agent).spaces, sessionCount: store.sessionCountOf(agentId) };
      }),
      delete: async (agentId) => mockCall(() => {
        store.requireAgent(agentId);
        for (const space of store.spaces.values()) {
          if (space.record.members.some((member) => member.agentId === agentId)) store.removeMember(space, agentId);
        }
        store.agents.delete(agentId);
        store.pushAgents({ type: "removed", agentId });
      }),
      watch: async (on) => mockCall(() => {
        store.setWatch("agents", on);
        return on ? store.globalAgents() : [];
      }),
    },

    spaces: {
      list: async () => mockCall(() => [...store.spaces.values()].map((space) => store.summary(space))),
      get: async (spaceId) => mockCall(() => {
        const space = store.spaces.get(spaceId);
        return space ? store.detail(space) : null;
      }),
      create: async (input) => mockCall(() => {
        const name = requireName(input.name, "Space");
        const memberIds = [...new Set(input.memberAgentIds ?? [])];
        for (const agentId of memberIds) {
          const agent = store.requireAgent(agentId);
          if (agent.scope !== "global") throw new SpaceServiceError("NOT_GLOBAL", `${agent.name} 是局部 Agent，不能直接拉进新 Space。`);
        }
        const id = store.nextId("spc");
        const coordinator = store.newSession(id, "coordinator", undefined, `${name} · 协调`, input.workDir);
        const space = store.emptySpace({
          schemaVersion: 1, id, name, avatar: input.avatar ?? 1, instructions: input.instructions?.trim() ?? "",
          ...(input.workDir ? { workDir: input.workDir } : {}),
          coordinator: { sessionId: coordinator.id, model: input.coordinatorModel ?? null }, members: [], state: "active", createdAt: iso(),
        });
        space.states.set(coordinator.id, { status: "idle" });
        for (const agentId of memberIds) store.addMember(space, agentId, "user");
        store.pushList({ type: "added", summary: store.summary(space) });
        return store.detail(space);
      }),
      update: async ({ spaceId, patch }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        // 统一权限：改所有成员和协调 Agent 的会话（包括单独改过的）。
        if (patch.memberPermission !== undefined) {
          for (const sessionId of store.sessionIdsOf(space)) store.applySessionPermission(sessionId, patch.memberPermission);
        }
        const resyncedSessions: string[] = [];
        if (patch.workDir !== undefined) {
          const root = patch.workDir ?? store.clock.db.bootstrap.workspaceRoot;
          const localIds = [space.record.coordinator.sessionId, ...space.record.members.filter((member) => member.location === "local" && !member.worktree).map((member) => member.sessionId)];
          for (const sessionId of localIds) {
            const session = store.clock.db.sessions.get(sessionId);
            if (session && session.workspaceRoot !== root) {
              session.workspaceRoot = root;
              resyncedSessions.push(sessionId);
            }
          }
        }
        const record = store.replaceRecord(space, {
          ...(patch.memberPermission !== undefined ? { memberPermission: patch.memberPermission } : {}),
          ...(patch.name !== undefined ? { name: requireName(patch.name, "Space") } : {}),
          ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
          ...(patch.workDir !== undefined ? { workDir: patch.workDir ?? undefined } : {}),
          ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
          ...(patch.coordinatorModel !== undefined ? { coordinator: { ...space.record.coordinator, model: patch.coordinatorModel } } : {}),
        });
        for (const sessionId of resyncedSessions) emitSessionResync(store.clock, sessionId);
        return record;
      }),
      addMember: async ({ spaceId, agentId }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const agent = store.requireAgent(agentId);
        if (agent.scope !== "global") throw new SpaceServiceError("NOT_GLOBAL", `${agent.name} 是局部 Agent，要先「留下」才能拉进别的 Space。`);
        if (space.record.members.some((member) => member.agentId === agentId)) throw new SpaceServiceError("CONFLICT", `${agent.name} 已经在这个 Space 里了。`);
        return store.addMember(space, agentId, "user");
      }),
      setServerMode: async ({ spaceId, agentId, mode }) => mockCall(() => { store.setServerMode(store.activeSpace(spaceId), agentId, mode); }),
      removeMember: async ({ spaceId, agentId }) => mockCall(() => { store.removeMember(store.activeSpace(spaceId), agentId); }),
      sendMember: async ({ spaceId, agentId, input }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const member = space.record.members.find((item) => item.agentId === agentId);
        if (!member) throw new SpaceServiceError("NOT_MEMBER", "这个 Agent 不在这个 Space 里。");
        return { callId: member.location === "server" ? store.sendRemote(space, member, input) : store.nextId("call") };
      }),
      stopMember: async ({ spaceId, agentId }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const member = space.record.members.find((item) => item.agentId === agentId);
        if (!member) throw new SpaceServiceError("NOT_MEMBER", "这个 Agent 不在这个 Space 里。");
        store.setStatus(space, store.stateKeyOf(member), "idle");
        return { callIds: [] };
      }),
      setMemberPermission: async ({ spaceId, agentId, permissionMode, version }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const member = space.record.members.find((item) => item.agentId === agentId);
        if (!member) throw new SpaceServiceError("NOT_MEMBER", "这个 Agent 不在这个 Space 里。");
        return store.setRemotePermission(space, member, permissionMode, version);
      }),
      previewArchive: async (spaceId) => mockCall(() => ({ runningMembers: runningCount(store, store.require(spaceId)) })),
      archive: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        if (space.record.state === "archived") return space.record;
        const record = store.replaceRecord(space, { state: "archived", archivedAt: iso() });
        for (const sessionId of store.sessionIdsOf(space)) store.setStatus(space, sessionId, "halted");
        store.refreshAwaiting(space);
        return record;
      }),
      restore: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        if (space.record.state === "active") return space.record;
        const record = store.replaceRecord(space, { state: "active", archivedAt: undefined });
        for (const sessionId of store.sessionIdsOf(space)) store.setStatus(space, sessionId, "idle");
        return record;
      }),
      previewDelete: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        const localAgents = [...store.agents.values()]
          .filter((agent) => typeof agent.scope === "object" && "space" in agent.scope && agent.scope.space === spaceId)
          .map((agent) => ({ id: agent.id, name: agent.name }));
        return { runningMembers: runningCount(store, space), localAgents };
      }),
      delete: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        for (const sessionId of store.sessionIdsOf(space)) db.sessions.delete(sessionId);
        for (const agent of [...store.agents.values()]) {
          if (typeof agent.scope === "object" && "space" in agent.scope && agent.scope.space === spaceId) {
            store.agents.delete(agent.id);
            store.pushAgents({ type: "removed", agentId: agent.id });
          }
        }
        store.spaces.delete(spaceId);
        forgetSpaceInChannels(spaceId);
        store.pushList({ type: "removed", id: spaceId });
        // 被观察的页面重读会拿到 null。
        if (store.isObserved(spaceId)) clock.emit("spaceChanged", { spaceId, type: "resync" });
        store.observe(spaceId, false);
      }),
      messages: async ({ spaceId, before, limit }) => mockCall((): SpaceMessagePage => {
        const space = store.require(spaceId);
        const size = Math.max(1, Math.min(limit ?? DEFAULT_PAGE, 200));
        const older = before === undefined ? space.messages : space.messages.filter((entry) => entry.seq < before);
        const entries = older.slice(-size);
        const first = entries[0];
        return { entries, ...(first && older.length > entries.length ? { nextBefore: first.seq } : {}) };
      }),
      library: async (spaceId) => mockCall(() => [...store.require(spaceId).library]),
      // 和主进程一致：只认交付记录里有的路径；文件已经不在了是 NOT_FOUND。
      revealLibraryFile: async ({ spaceId, path }) => mockCall(() => {
        const entry = store.require(spaceId).library.find((item) => item.path === path);
        if (!entry) throw new SpaceServiceError("NOT_FOUND", `库里没有这个文件：${path}。`);
        if (!entry.exists) throw new SpaceServiceError("NOT_FOUND", `这个文件已经不在了：${path}。`);
      }),
      stats: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        const counter = new SpaceMessageCounter();
        for (const entry of space.messages) counter.add(entry);
        return assembleSpaceStats({
          detail: store.detail(space),
          usage: withUnknownCost(space.usage ?? emptyUsage(spaceId), store.unknownCost),
          messages: counter.counts(),
          tasks: space.board.tasks,
        });
      }),
      markViewed: async ({ spaceId, viewId }) => mockCall(() => {
        const space = store.require(spaceId);
        const key = store.stateKeyOfView(space, viewId);
        if (key !== undefined && space.states.get(key)?.status === "has-result") store.setStatus(space, key, "idle");
      }),
      dismissKeep: async ({ spaceId, agentId }) => mockCall(() => {
        const space = store.require(spaceId);
        if (!space.record.keepSuggested?.includes(agentId)) return;
        store.replaceRecord(space, {
          keepSuggested: space.record.keepSuggested.filter((id) => id !== agentId),
          keepDismissed: [...(space.record.keepDismissed ?? []), agentId],
        });
      }),
      board: async (spaceId) => mockCall(() => {
        const space = store.require(spaceId);
        return { spaceId, version: space.board.version, tasks: [...space.board.tasks], notices: [...space.board.notices] };
      }),
      watchList: async (on) => mockCall(() => {
        store.setWatch("list", on);
        return on ? [...store.spaces.values()].map((space) => store.summary(space)) : [];
      }),
      observe: async (spaceId) => mockCall((): SpaceDetail | null => {
        const space = store.spaces.get(spaceId);
        if (!space) return null;
        store.observe(spaceId, true);
        return store.detail(space);
      }),
      unobserve: async (spaceId) => mockCall(() => { store.observe(spaceId, false); }),
    },

    subscriptions: {
      list: async (spaceId) => mockCall(() => [...store.require(spaceId).subscriptions]),
      create: async ({ spaceId, input }) => mockCall(() => createSubscription(store.activeSpace(spaceId), input)),
      update: async ({ spaceId, subscriptionId, patch }) => mockCall(() => updateSubscription(store.activeSpace(spaceId), subscriptionId, patch)),
      delete: async ({ spaceId, subscriptionId }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        rejectManaged(viewOf(space, subscriptionId));
        space.subscriptions = space.subscriptions.filter((item) => item.id !== subscriptionId);
      }),
      test: async ({ source, input }) => mockCall(() => {
        const definition = sourceOf(source);
        const saved = input.account ? store.channels.some((channel) => channel.id === input.account?.id) : false;
        if (input.account && !input.account.secret && !saved) return { ok: false, message: "这个账号没有填凭据。" };
        if (input.account?.secret === "bad") return { ok: false, message: "凭据被对方拒绝（401）。" };
        if (definition.kind === "feishu") return { ok: true, message: `连接正常，机器人「ActSpace 助手」在 ${FAKE_GROUPS.length} 个群里` };
        return { ok: true, message: "连接正常。" };
      }),
      sources: async () => mockCall(() => [...MOCK_SOURCE_DEFINITIONS]),
      listChannels: async () => mockCall(() => store.channels.map((channel) => store.channelView(channel))),
      saveChannel: async (input: ChannelInput) => mockCall(() => {
        const source = sourceOf(input.kind);
        if (!isChannelSource(source)) throw new SpaceServiceError("INVALID_ARGUMENT", `${source.displayName} 不是渠道，定时和 Webhook 在 Space 的订阅页里建。`);
        const prior = input.id ? store.channels.find((channel) => channel.id === input.id) : undefined;
        if (input.id && !prior) throw new SpaceServiceError("NOT_FOUND", `没有这个渠道：${input.id}。`);
        store.activeSpace(input.spaceId);
        const routes = Object.fromEntries(Object.entries(input.routes ?? {}).filter(([, target]) => target !== input.spaceId));
        for (const target of Object.values(routes)) store.activeSpace(target);
        const hasSecret = input.secret === undefined ? prior?.hasSecret ?? false : input.secret !== "";
        const channel: Omit<ChannelView, "status"> = {
          id: prior?.id ?? store.nextId("ac"), kind: source.kind, name: input.name?.trim() || autoChannelName(source, input.config),
          config: input.config, hasSecret, spaceId: input.spaceId, routes, filter: input.filter ?? {}, replyAllowed: input.replyAllowed ?? true,
          createdAt: prior?.createdAt ?? iso(), updatedAt: iso(),
        };
        store.channels = prior ? store.channels.map((item) => (item.id === channel.id ? channel : item)) : [...store.channels, channel];
        store.channelHealth.delete(channel.id);
        syncManaged(channel);
        return store.channelView(channel);
      }),
      deleteChannel: async (channelId) => mockCall(() => {
        if (!store.channels.some((channel) => channel.id === channelId)) throw new SpaceServiceError("NOT_FOUND", `没有这个渠道：${channelId}。`);
        store.channels = store.channels.filter((channel) => channel.id !== channelId);
        store.channelHealth.delete(channelId);
        for (const space of store.spaces.values()) space.subscriptions = space.subscriptions.filter((item) => item.managedBy !== channelId);
      }),
      routeTargets: async ({ kind, account }) => mockCall(() => {
        const source = sourceOf(kind);
        if (source.channel?.route?.targets !== "source") throw new SpaceServiceError("INVALID_ARGUMENT", `${source.displayName} 不需要列出可选项。`);
        if (account.secret === "bad") throw new SpaceServiceError("INVALID_ARGUMENT", "没有读取群列表的权限。到飞书开放平台给应用加上「获取群组信息」权限，再点刷新。");
        if (!account.secret && !store.channels.some((channel) => channel.id === account.id)) throw new SpaceServiceError("INVALID_ARGUMENT", "还没填 App ID 和 App Secret，没法读取群列表。");
        return FAKE_GROUPS.map((group) => ({ ...group }));
      }),
      // 和真实服务一致：返回全部提议（含已同意、已拒绝的），界面用 status 决定卡片是待处理还是变灰。
      listProposals: async (spaceId) => mockCall(() => [...store.require(spaceId).proposals]),
      // 和真实服务一致：只有失败的回复能重发；已发出的拒绝并写明原因。重发后推 reply-pending，再推 replied。
      retryReply: async ({ spaceId, eventId }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const reply = space.messages.find((entry) => entry.kind === "reply" && entry.eventId === eventId);
        if (!reply) throw new SpaceServiceError("NOT_FOUND", "这个事件还没有回复过，没有可以重试的回复。");
        if (!store.failedReplies.has(eventId)) throw new SpaceServiceError("CONFLICT", "这条回复已经发出去了，不用重试。");
        const source = reply.to[0]?.kind === "external" ? reply.to[0].source : "";
        const subscription = space.subscriptions.find((item) => item.source === source);
        if (!subscription) throw new SpaceServiceError("NOT_FOUND", "这个事件对应的订阅已经不存在了，不能回复。");
        store.failedReplies.delete(eventId);
        const change = (stage: "reply-pending" | "replied") => store.pushSpace(spaceId, { type: "subscription", change: { type: "reply", subscriptionId: subscription.id, eventId, stage } });
        change("reply-pending");
        clock.schedule(() => change("replied"), 600);
        return { replyId: `rpl_${eventId}`, state: "pending" as const };
      }),
      decideProposal: async ({ spaceId, proposalId, decision }) => mockCall(() => {
        const space = store.activeSpace(spaceId);
        const proposal = space.proposals.find((item) => item.id === proposalId && item.status === "pending");
        if (!proposal) throw new SpaceServiceError("NOT_FOUND", `没有待处理的提议：${proposalId}。`);
        const settle = (status: "approved" | "rejected") => {
          space.proposals = space.proposals.map((item) => (item.id === proposalId ? { ...item, status } : item));
          store.refreshAwaiting(space);
        };
        if (decision.decision === "reject") {
          settle("rejected");
          return null;
        }
        const saved = createSubscription(space, { ...decision.subscription, createdBy: "proposal" });
        settle("approved");
        return saved;
      }),
    },
  };
}

function runningCount(store: MockSpaceStore, space: MockSpace): number {
  return store.sessionIdsOf(space).filter((sessionId) => space.states.get(sessionId)?.status === "working").length;
}
