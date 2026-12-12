import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { removeAgentConfig } from "@actspace/harness-repo";
import { BUILTIN_ENGINE_AGENT_IDS, homePath, nextAgentAvatar, serverAgentId, SpaceServiceError, type AgentConfigSummary, type AgentModelRef, type AgentCreateInput, type AgentDeletePreview, type AgentDetail, type AgentPatch, type AgentRecord,
  type AgentScope, type AgentSessionSummary, type AgentSpaceMembership, type RosterChange, type RosterListOptions, type RosterService, type SpaceRecord } from "@actspace/shared";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { assertAgentId, HOST_ID, immutableRecord, loadAgents, normalizeEngineModel, validScope, writeAgent } from "./storage.js";

import { DEFAULT_AGENT_ID } from "@actspace/shared";
export { DEFAULT_AGENT_ID };
export type RosterModels = {
  default(): AgentModelRef | null;
  available(ref: AgentModelRef): boolean;
  setDefault(ref: AgentModelRef | null, revision?: string): Promise<void>;
};
export type RosterOptions = {
  readonly models?: RosterModels;
  readonly busy?: (sessionId: string) => boolean;
  readonly liveOwner?: (sessionId: string) => string | undefined;
  readonly dataRoot: string;
  /** An ephemeral run (CLI without `--persist`): the two built-in engine Agents live in memory and are written only when one is changed. */
  readonly ephemeral?: boolean;
  /** S's paged Agent query, adapted from AgentApplication.listSessionsByAgent / session.runtime.listByAgent. */
  readonly listSessionsByAgent?: (agentId: string, input: { readonly after?: string; readonly limit: number }) => Promise<{ readonly items: readonly RuntimeSessionListItem[]; readonly nextCursor?: string }>;
  readonly getSpace?: (spaceId: string) => Promise<SpaceRecord | null>;
  readonly spacesOf?: (agentId: string) => Promise<readonly AgentSpaceMembership[]>;
  /** D2 supplies the configuration summary; identity storage does not interpret harness configuration. */
  readonly configOf?: (agentId: string) => Promise<AgentConfigSummary>;
  readonly onChange?: (change: RosterChange) => void;
  readonly onObserverError?: (error: unknown) => void;
};

/** 一台服务器在名册里的样子。`model` 为 null 是「手」（服务器没配模型），否则是「Agent」，模型只用来显示。 */
export type ServerAgentInput = { readonly hostId: string; readonly name: string; readonly model: AgentModelRef | null };

/**
 * 桌面主进程调的几个方法：服务器增删改名、角色变化时同步名册。普通调用方（界面、工具）改不了服务器 Agent，
 * 走 `update`/`delete` 会得到 `SERVER_READONLY`。
 */
export interface ServerAgentRoster {
  /** 没有就按 `agt_srv_<hostId>` 写一条；有就只更新名字和模型（没变不写，不推变化）。 */
  upsertServerAgent(input: ServerAgentInput): Promise<AgentRecord>;
  renameServerAgent(hostId: string, name: string): Promise<AgentRecord>;
  /** 角色变化：`model` 为 null 变成手，非 null 变成 Agent。 */
  setServerAgentModel(hostId: string, model: AgentModelRef | null): Promise<AgentRecord>;
  /** 设置里移除服务器：删掉这条记录。没有就什么都不做。 */
  removeServerAgent(hostId: string): Promise<void>;
  /** 应用启动：按服务器列表补齐缺的，名册里有、列表里已经没有的记录删掉。 */
  syncServerAgents(servers: readonly ServerAgentInput[]): Promise<void>;
}

export class AgentRoster implements RosterService, ServerAgentRoster {
  readonly #agents = new Map<string, AgentRecord>();
  readonly #owners = new Map<string, string>();
  readonly #listeners = new Set<(change: RosterChange) => void>();
  #tail: Promise<unknown> = Promise.resolve();
  readonly #ready: Promise<void>;

  constructor(private readonly options: RosterOptions) {
    this.#ready = loadAgents(options.dataRoot, options.onObserverError).then(async records => {
      for (const record of records) this.#agents.set(record.id, record);
      if (!this.#agents.has(DEFAULT_AGENT_ID)) {
        const record = immutableRecord({ schemaVersion: 1, id: DEFAULT_AGENT_ID, name: "ActSpace",
          description: "", avatar: 0, model: null, scope: "global", origin: "builtin", createdAt: new Date().toISOString() });
        if (!options.ephemeral) await writeAgent(options.dataRoot, record);
        this.#agents.set(record.id, record);
      }
      await this.#assignMissingAvatars();
      for (const engine of ["claude-code", "codex"] as const) {
        const id = BUILTIN_ENGINE_AGENT_IDS[engine];
        if (this.#agents.has(id)) continue;
        // An invalid engine record was skipped while loading; leave its file for the user to repair.
        const exists = await stat(homePath(options.dataRoot, "agents", id, "agent.json")).then(() => true,
          (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
        if (exists) continue;
        const record = immutableRecord({ schemaVersion: 1, id, name: engine === "claude-code" ? "Claude Code" : "Codex",
          description: "", avatar: 0, model: null, scope: "global", origin: "builtin", engine, createdAt: new Date().toISOString() });
        if (options.ephemeral !== true) await writeAgent(options.dataRoot, record);
        this.#agents.set(id, record);
      }
    });
  }

  /**
   * 头像是 0（升级迁移写的，或老版本建的）的记录，按创建时间从早到晚补号：每补一个都计入已用，写回文件。
   * 写失败不挡启动，这一条下次启动再补。
   */
  async #assignMissingAvatars(): Promise<void> {
    const missing = [...this.#agents.values()].filter(agent => agent.avatar === 0 && agent.origin !== "builtin" && agent.origin !== "server").sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (const agent of missing) {
      const next = immutableRecord({ ...agent, avatar: nextAgentAvatar([...this.#agents.values()].map(item => item.avatar)) });
      try { await writeAgent(this.options.dataRoot, next); } catch (error) { this.options.onObserverError?.(error); continue; }
      this.#agents.set(next.id, next);
    }
  }

  async ready(): Promise<void> { await this.#ready; }

  #view(agent: AgentRecord): AgentRecord & { runnable?: boolean } {
    if (agent.engine || agent.server || !this.options.models) return agent;
    const models = this.options.models;
    const model = agent.id === DEFAULT_AGENT_ID ? models?.default() ?? null : agent.model;
    return Object.freeze({ ...agent, model, runnable: !!models && (!!model && models.available(model) || !!models.default()) });
  }
  refreshModels(): void {
    for (const agent of this.#agents.values()) {
      if (!agent.engine && !agent.server) this.#emit({ type: "updated", agent: this.#view(agent) });
    }
  }
  #check(ref?: AgentModelRef | null): void {
    if (ref && this.options.models && !this.options.models.available(ref)) throw new SpaceServiceError("INVALID_ARGUMENT", "此服务没有可用的所选模型。");
  }
  async list(options: RosterListOptions = {}): Promise<readonly AgentRecord[]> {
    await this.#ready;
    return [...this.#agents.values()].filter(agent => {
      if (options.scope === "imported") return !!agent.server;
      if (options.scope === "published") return agent.scope === "global" && !agent.server && !agent.engine;
      return options.scope === "all" || agent.scope === "global";
    }).map(agent => this.#view(agent));
  }

  async get(agentId: string): Promise<AgentRecord | null> {
    await this.#ready;
    const agent = this.#agents.get(agentId);
    return agent ? this.#view(agent) : null;
  }

  async detail(agentId: string): Promise<AgentDetail | null> {
    const agent = await this.get(agentId);
    if (!agent) return null;
    const [config, spaces, recentSessions] = await Promise.all([
      agentId === DEFAULT_AGENT_ID ? { bundles: [], contextFiles: [] } : this.options.configOf?.(agentId) ?? { bundles: [], contextFiles: [] },
      this.options.spacesOf?.(agentId) ?? [], this.sessionsOf(agentId, { limit: 20 }),
    ]);
    return { agent, config, spaces, recentSessions };
  }

  async create(input: AgentCreateInput): Promise<AgentRecord> {
    // Snapshot input before queuing; later caller mutation cannot change the pending write.
    const scope = input.scope ?? "global";
    if (!validScope(scope)) throw new SpaceServiceError("INVALID_ARGUMENT", "Agent scope must be global, a Space or a session.");
    const draft = immutableRecord({ schemaVersion: 1, id: input.id ?? `agt_${randomUUID()}`, name: typeof input.name === "string" ? input.name.trim() : input.name, description: input.description ?? "",
      avatar: input.avatar ?? 0, model: input.model ?? null, scope,
      origin: input.origin ?? (scope === "global" ? "user" : "space" in scope ? "coordinator" : "evolved"), createdAt: new Date().toISOString() });
    return this.#mutate(async () => {
      this.#check(draft.model);
      if (this.#agents.has(draft.id)) throw new SpaceServiceError("CONFLICT", `Agent ${draft.id} already exists.`);
      // 没指定头像（或给 0）：在现有全部 Agent 里取用得最少的号，排在队列里取，连着建几个也不会撞。
      const next = draft.avatar === 0 ? immutableRecord({ ...draft, avatar: nextAgentAvatar([...this.#agents.values()].map(agent => agent.avatar)) }) : draft;
      await writeAgent(this.options.dataRoot, next);
      this.#agents.set(next.id, next);
      const result = this.#view(next);
      this.#emit({ type: "added", agent: result });
      return result;
    });
  }

  update(agentId: string, patch: AgentPatch, revision?: string): Promise<AgentRecord> {
    const snapshot = { ...patch,
      ...(patch.model ? { model: { ...patch.model } } : {}),
      ...(patch.engineModel && typeof patch.engineModel === "object" && !Array.isArray(patch.engineModel) ? { engineModel: { ...patch.engineModel } } : {}) };
    return this.#mutate(async () => {
      const prior = this.#require(agentId);
      if (prior.origin === "server") assertMutable(prior);
      this.#check(snapshot.model);
      if (agentId === DEFAULT_AGENT_ID && snapshot.engineModel !== undefined) assertMutable(prior);
      if (prior.origin === "builtin" && agentId !== DEFAULT_AGENT_ID && Object.keys(snapshot).some(key => key !== "engineModel")) assertMutable(prior);
      // Whitelist mutable fields: never allow a runtime caller to patch identity or scope.
      const fields: AgentPatch = { ...(snapshot.name !== undefined ? { name: snapshot.name.trim() } : {}),
        ...(snapshot.description !== undefined ? { description: snapshot.description } : {}), ...(snapshot.avatar !== undefined ? { avatar: snapshot.avatar } : {}),
        ...(snapshot.model !== undefined ? { model: snapshot.model } : {}),
        ...(snapshot.engineModel !== undefined ? { engineModel: normalizeEngineModel(snapshot.engineModel) } : {}) };
      const next = immutableRecord({ ...prior, ...fields, ...(agentId === DEFAULT_AGENT_ID ? { model: null } : {}) });
      if (agentId === DEFAULT_AGENT_ID && snapshot.model !== undefined) {
        if (!this.options.models) throw new SpaceServiceError("CONFLICT", "模型设置不可用。");
        await this.options.models.setDefault(snapshot.model, revision);
      }
      await writeAgent(this.options.dataRoot, next);
      this.#agents.set(agentId, next);
      const result = this.#view(next);
      this.#emit({ type: "updated", agent: result });
      return result;
    });
  }

  promote(agentId: string, options: { readonly name?: string } = {}): Promise<AgentRecord> {
    const name = options.name?.trim();
    return this.#mutate(async () => {
      const prior = this.#require(agentId);
      assertMutable(prior);
      if (typeof prior.scope === "object" && "space" in prior.scope) {
        if (!this.options.getSpace) throw new SpaceServiceError("CONFLICT", `Cannot promote Agent ${agentId}: Space status is unavailable.`);
        const space = await this.options.getSpace(prior.scope.space);
        if (!space) throw new SpaceServiceError("NOT_FOUND", `Cannot promote Agent ${agentId}: its Space ${prior.scope.space} was deleted.`);
        if (space.state === "archived") throw new SpaceServiceError("ARCHIVED", `Cannot promote Agent ${agentId}: Space ${space.id} is archived. Restore the Space first.`);
      }
      const next = immutableRecord({ ...prior, scope: "global", ...(name !== undefined ? { name } : {}),
        ...(prior.scope !== "global" ? { promotedAt: new Date().toISOString() } : {}) });
      await writeAgent(this.options.dataRoot, next);
      this.#agents.set(agentId, next);
      const result = this.#view(next);
      this.#emit({ type: "promoted", agent: result });
      return result;
    });
  }

  /** Cold, user-triggered path (a delete confirmation): counts the Agent's sessions page by page from the index, never from journals. */
  async previewDelete(agentId: string): Promise<AgentDeletePreview & { busySessionIds?: string[] }> {
    assertAgentId(agentId);
    if (!(await this.get(agentId))) throw new SpaceServiceError("NOT_FOUND", "这个 Agent 不存在或已被删除，请刷新后重试。");
    const spaces = (await this.options.spacesOf?.(agentId)) ?? [];
    let sessionCount = 0;
    const busySessionIds: string[] = [];
    if (this.options.listSessionsByAgent) {
      let after: string | undefined;
      for (;;) {
        const page = await this.options.listSessionsByAgent(agentId, { limit: 500, ...(after ? { after } : {}) });
        for (const item of page.items) if (item.ownerAgentId === agentId) {
          sessionCount++;
          if (this.options.busy?.(item.sessionId)) busySessionIds.push(item.sessionId);
        }
        if (!page.nextCursor || page.nextCursor === after) break;
        after = page.nextCursor;
      }
    }
    return { spaces, sessionCount, ...(busySessionIds.length ? { busySessionIds } : {}) };
  }

  delete(agentId: string): Promise<void> { return this.#mutate(async () => {
    if (!this.#agents.has(agentId)) return;
    assertMutable(this.#require(agentId));
    const preview = await this.previewDelete(agentId);
    if (preview.busySessionIds?.length || preview.spaces.length || preview.sessionCount)
      throw new SpaceServiceError("CONFLICT", "仍有任务、会话或 Space 在使用这个 Agent。");
    await this.#remove(agentId);
  }); }

  async upsertServerAgent(input: ServerAgentInput): Promise<AgentRecord> {
    const hostId = assertHostId(input.hostId), name = input.name.trim(), model = input.model ? { ...input.model } : null;
    return this.#mutate(() => this.#upsertServer(hostId, name, model));
  }
  async renameServerAgent(hostId: string, name: string): Promise<AgentRecord> {
    assertHostId(hostId);
    const next = name.trim();
    return this.#mutate(() => { const prior = this.#requireServer(hostId); return this.#upsertServer(hostId, next, prior.model); });
  }
  async setServerAgentModel(hostId: string, model: AgentModelRef | null): Promise<AgentRecord> {
    assertHostId(hostId);
    const snapshot = model ? { ...model } : null;
    return this.#mutate(() => { const prior = this.#requireServer(hostId); return this.#upsertServer(hostId, prior.name, snapshot); });
  }
  async removeServerAgent(hostId: string): Promise<void> {
    assertHostId(hostId);
    return this.#mutate(() => this.#remove(serverAgentId(hostId), true));
  }
  async syncServerAgents(servers: readonly ServerAgentInput[]): Promise<void> {
    const wanted = servers.map(server => ({ hostId: assertHostId(server.hostId), name: server.name.trim(), model: server.model ? { ...server.model } : null }));
    return this.#mutate(async () => {
      const known = new Set(wanted.map(server => server.hostId));
      for (const agent of [...this.#agents.values()])
        if (agent.origin === "server" && agent.server && !known.has(agent.server.hostId)) {
          this.options.onObserverError?.(new SpaceServiceError("NOT_FOUND", `Server Agent ${agent.id} has no matching server in settings; removed.`));
          await this.#remove(agent.id, true);
        }
      // Existing records keep their name and model: the next connection refreshes them; this only fills what is missing.
      for (const server of wanted) if (!this.#agents.has(serverAgentId(server.hostId))) await this.#upsertServer(server.hostId, server.name, server.model);
    });
  }
  #requireServer(hostId: string): AgentRecord {
    const agent = this.#require(serverAgentId(hostId));
    if (agent.origin !== "server") throw new SpaceServiceError("INVALID_ARGUMENT", `Agent ${agent.id} is not a server Agent.`);
    return agent;
  }
  async #upsertServer(hostId: string, name: string, model: AgentModelRef | null): Promise<AgentRecord> {
    const id = serverAgentId(hostId), prior = this.#agents.get(id);
    if (prior && prior.origin !== "server") throw new SpaceServiceError("CONFLICT", `Agent ${id} already exists and is not a server Agent.`);
    if (prior && prior.name === name && JSON.stringify(prior.model) === JSON.stringify(model)) return prior;
    // Avatar 0: the server mark is one fixed figure, never part of the ordinary Agents' avatar rotation.
    const next = immutableRecord({ schemaVersion: 1, id, name, description: prior?.description ?? "", avatar: 0, model, scope: "global", origin: "server",
      server: { hostId }, createdAt: prior?.createdAt ?? new Date().toISOString() });
    await writeAgent(this.options.dataRoot, next);
    this.#agents.set(id, next);
    this.#emit({ type: prior ? "updated" : "added", agent: next });
    return next;
  }

  deleteLocal(scope: Exclude<AgentScope, "global">): Promise<readonly string[]> {
    if (!validScope(scope) || typeof scope !== "object") throw new SpaceServiceError("INVALID_ARGUMENT", "A Space or session scope is required.");
    const target = { ...scope };
    return this.#mutate(async () => {
      const agents = [...this.#agents.values()].filter(agent => sameScope(agent.scope, target));
      for (const agent of agents) assertMutable(agent);
      const removed: string[] = [];
      for (const agent of agents) { await this.#remove(agent.id); removed.push(agent.id); }
      return removed;
    });
  }

  async #remove(agentId: string, server = false): Promise<void> {
    assertAgentId(agentId);
    if (!this.#agents.has(agentId)) return;
    // A server Agent goes only with its server (removeServerAgent / sync), never through the ordinary delete.
    if (!server) assertMutable(this.#require(agentId));
    // Remove only this Agent's configuration; the shared bundle pool and all session ownership remain intact. A server Agent has no config directory.
    if (!server) await removeAgentConfig(this.options.dataRoot, agentId);
    await rm(homePath(this.options.dataRoot, "agents", agentId), { recursive: true, force: true });
    this.#agents.delete(agentId);
    this.#emit({ type: "removed", agentId });
  }

  async agentOfSession(sessionId: string): Promise<AgentRecord | null> {
    const owner = this.ownerOf(sessionId);
    return owner === undefined ? null : this.get(owner);
  }

  /** O(1) per permission check, independent of all Journal lengths. */
  ownerOf(sessionId: string): string | undefined { return this.#owners.get(sessionId) ?? this.options.liveOwner?.(sessionId); }
  trackSession(sessionId: string, agentId: string | null): void {
    if (agentId !== null) assertAgentId(agentId);
    if (agentId === null) this.#owners.delete(sessionId);
    else this.#owners.set(sessionId, agentId);
  }

  async sessionsOf(agentId: string, options: { readonly limit?: number; readonly before?: string } = {}): Promise<readonly AgentSessionSummary[]> {
    assertAgentId(agentId);
    const limit = options.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new SpaceServiceError("INVALID_ARGUMENT", "Session limit must be between 1 and 500.");
    if (!this.options.listSessionsByAgent) throw new SpaceServiceError("CONFLICT", "Agent session query is unavailable.");
    const page = await this.options.listSessionsByAgent(agentId, { limit, ...(options.before ? { after: options.before } : {}) });
    return page.items.filter(item => item.ownerAgentId === agentId).map(item => ({ sessionId: item.sessionId,
      ...(item.metadata.title ? { title: item.metadata.title } : {}), updatedAt: item.updatedAt, ...(item.space ? { spaceId: item.space.spaceId } : {}) }));
  }

  async assertCanOwnSession(agentId: string): Promise<AgentRecord> { return assertCanOwnSession(this, agentId); }
  async listLocal(scope: Exclude<AgentScope, "global">): Promise<readonly AgentRecord[]> { return listLocalAgents(this, scope); }
  observe(listener: (change: RosterChange) => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }

  #require(agentId: string): AgentRecord {
    const agent = this.#agents.get(agentId);
    if (!agent) throw new SpaceServiceError("NOT_FOUND", "这个 Agent 不存在或已被删除，请刷新后重试。");
    return agent;
  }

  #emit(change: RosterChange): void {
    // An observer failure cannot turn a successful durable mutation into a rejected write.
    for (const listener of [...this.#listeners, ...(this.options.onChange ? [this.options.onChange] : [])]) {
      try { listener(change); } catch (error) { this.options.onObserverError?.(error); }
    }
  }

  #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(() => this.#ready).then(operation);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  async dispose(): Promise<void> { await this.#tail; this.#listeners.clear(); }
}

function assertHostId(hostId: string): string {
  if (typeof hostId !== "string" || !HOST_ID.test(hostId)) throw new SpaceServiceError("INVALID_ARGUMENT", `Server id is not path-safe: ${String(hostId)}`);
  return hostId;
}

function assertMutable(agent: AgentRecord): void {
  if (agent.origin === "server") throw new SpaceServiceError("SERVER_READONLY", "服务器 Agent 跟着设置里的服务器走，要改名或删除请去设置 › Agent 服务器。");
  if (agent.origin === "builtin") throw new SpaceServiceError("BUILTIN_READONLY", "内置 Agent 只能修改模型和推理强度，不能修改身份或删除。");
}

function sameScope(left: AgentScope, right: Exclude<AgentScope, "global">): boolean {
  return typeof left === "object" && (("space" in left && "space" in right && left.space === right.space)
    || ("session" in left && "session" in right && left.session === right.session));
}

/** Shared contract stays unchanged; session-creation callers can use this guard with any RosterService. */
export async function assertCanOwnSession(roster: Pick<RosterService, "get">, agentId: string): Promise<AgentRecord> {
  const agent = await roster.get(agentId);
  if (!agent) throw new SpaceServiceError("NOT_FOUND", "这个 Agent 不存在或已被删除，请刷新后重试。");
  if (agent.scope !== "global") throw new SpaceServiceError("NOT_GLOBAL", `Cannot create session under local Agent ${agentId}. Promote it to the global roster first.`);
  return agent;
}

export async function listLocalAgents(roster: Pick<RosterService, "list">, scope: Exclude<AgentScope, "global">): Promise<readonly AgentRecord[]> {
  if (!validScope(scope) || typeof scope !== "object") throw new SpaceServiceError("INVALID_ARGUMENT", "A Space or session scope is required.");
  return (await roster.list({ scope: "all" })).filter(agent => sameScope(agent.scope, scope));
}
