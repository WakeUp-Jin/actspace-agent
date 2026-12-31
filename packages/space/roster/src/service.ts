import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { removeAgentConfig } from "@actspace/harness-repo";
import { BUILTIN_ENGINE_AGENT_IDS, homePath, nextAgentAvatar, SpaceServiceError, type AgentConfigSummary, type AgentModelRef, type AgentCreateInput, type AgentDeletePreview, type AgentDetail, type AgentPatch, type AgentRecord,
  type AgentScope, type AgentSessionSummary, type AgentSpaceMembership, type RosterChange, type RosterListOptions, type RosterService, type SpaceRecord } from "@actspace/shared";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { assertAgentId, immutableRecord, loadAgents, normalizeEngineModel, validScope, writeAgent } from "./storage.js";

import { imported, loadDisplay, saveDisplay } from "./peer-roster.js";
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

export type ServerAgentInput = import("@actspace/shared/host-protocol").PublishedInstance;
export interface ServerAgentRoster {
  syncServerAgents(hostId: string, items: readonly ServerAgentInput[] | null): Promise<void>;
}

export class AgentRoster implements RosterService, ServerAgentRoster {
  readonly #agents = new Map<string, AgentRecord>();
  readonly #owners = new Map<string, string>();
  readonly #listeners = new Set<(change: RosterChange) => void>();
  #tail: Promise<unknown> = Promise.resolve();
  readonly #ready: Promise<void>;

  constructor(private readonly options: RosterOptions) {
    this.#ready = loadAgents(options.dataRoot, options.onObserverError).then(async records => {
      for (const record of await loadDisplay(options.dataRoot, options.onObserverError)) this.#agents.set(record.id, record);
      for (const record of records) this.#agents.set(record.id, record);
      if (!this.#agents.has(DEFAULT_AGENT_ID)) {
        const exists = await stat(homePath(options.dataRoot, "agents", DEFAULT_AGENT_ID, "agent.json")).then(() => true,
          (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
        if (exists) throw new Error("默认 Agent 记录无效，请修复 agt_main/agent.json。");
        const record = immutableRecord({ schemaVersion: 1, id: DEFAULT_AGENT_ID, name: "ActSpace",
          description: "", avatar: 0, model: null, scope: "global", origin: "builtin", createdAt: new Date().toISOString() });
        if (!options.ephemeral) await writeAgent(options.dataRoot, record);
        this.#agents.set(record.id, record);
      }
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
      agent.server || agentId === DEFAULT_AGENT_ID ? { bundles: [], contextFiles: [] } : this.options.configOf?.(agentId) ?? { bundles: [], contextFiles: [] },
      this.options.spacesOf?.(agentId) ?? [], agent.server ? [] : this.sessionsOf(agentId, { limit: 20 }),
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

  updateLocal(agentId: string, spaceId: string, patch: Pick<AgentPatch, "name" | "description" | "model">, apply: () => Promise<void>) {
    return this.#update(agentId, patch, undefined, { spaceId, apply });
  }

  update(agentId: string, patch: AgentPatch, revision?: string) {
    return this.#update(agentId, patch, revision);
  }

  async #update(agentId: string, patch: AgentPatch, revision?: string,
    local?: { spaceId: string; apply: () => Promise<void> }): Promise<AgentRecord> {
    const snapshot = { ...patch,
      ...(patch.model ? { model: { ...patch.model } } : {}),
      ...(patch.engineModel && typeof patch.engineModel === "object" && !Array.isArray(patch.engineModel) ? { engineModel: { ...patch.engineModel } } : {}) };
    const prepare = () => {
      const prior = this.#require(agentId);
      if (local && (prior.scope === "global" || !("space" in prior.scope) || prior.scope.space !== local.spaceId))
        throw new SpaceServiceError("INVALID_ARGUMENT", "只能修改本 Space 的局部成员。");
      if (prior.origin === "server") assertMutable(prior);
      this.#check(snapshot.model);
      if (agentId === DEFAULT_AGENT_ID && snapshot.engineModel !== undefined) assertMutable(prior);
      if (prior.origin === "builtin" && agentId !== DEFAULT_AGENT_ID && Object.keys(snapshot).some(key => key !== "engineModel")) assertMutable(prior);
      // Whitelist mutable fields: never allow a runtime caller to patch identity or scope.
      const fields: AgentPatch = { ...(snapshot.name !== undefined ? { name: snapshot.name.trim() } : {}),
        ...(snapshot.description !== undefined ? { description: snapshot.description } : {}), ...(snapshot.avatar !== undefined ? { avatar: snapshot.avatar } : {}),
        ...(snapshot.model !== undefined ? { model: snapshot.model } : {}),
        ...(snapshot.engineModel !== undefined ? { engineModel: normalizeEngineModel(snapshot.engineModel) } : {}) };
      return immutableRecord({ ...prior, ...fields, ...(agentId === DEFAULT_AGENT_ID ? { model: null } : {}) });
    };
    // Domain writes take settings before the roster. Never await settings while holding the roster.
    if (agentId === DEFAULT_AGENT_ID && snapshot.model !== undefined) {
      await this.#ready;
      prepare(); // Reject invalid mixed patches before consuming a settings revision.
      if (!this.options.models) throw new SpaceServiceError("CONFLICT", "模型设置不可用。");
      await this.options.models.setDefault(snapshot.model, revision);
    }
    return this.#mutate(async () => {
      const next = prepare(); // Merge with the latest record after waiting.
      await local?.apply();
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
  async previewDelete(agentId: string): Promise<AgentDeletePreview> {
    assertAgentId(agentId);
    if (!(await this.get(agentId))) throw new SpaceServiceError("NOT_FOUND", "这个 Agent 不存在或已被删除，请刷新后重试。");
    const spaces = (await this.options.spacesOf?.(agentId)) ?? [];
    let sessionCount = 0;
    const busySessionIds = new Set<string>();
    if (this.options.listSessionsByAgent) {
      let after: string | undefined;
      for (;;) {
        const page = await this.options.listSessionsByAgent(agentId, { limit: 500, ...(after ? { after } : {}) });
        for (const item of page.items) if (item.ownerAgentId === agentId) {
          sessionCount++;
          if (this.options.busy?.(item.sessionId)) busySessionIds.add(item.sessionId);
        }
        if (!page.nextCursor || page.nextCursor === after) break;
        after = page.nextCursor;
      }
    }
    // A Space may already reference a worker before its session appears in the index.
    for (const { sessionId } of spaces) {
      if (this.options.busy?.(sessionId)) busySessionIds.add(sessionId);
    }
    return { spaces, sessionCount, ...(busySessionIds.size ? { busySessionIds: [...busySessionIds] } : {}) };
  }

  delete(agentId: string): Promise<void> { return this.#mutate(async () => {
    if (!this.#agents.has(agentId)) return;
    assertMutable(this.#require(agentId));
    const preview = await this.previewDelete(agentId);
    if (preview.busySessionIds?.length)
      throw new SpaceServiceError("CONFLICT", "这个 Agent 还有运行中、排队或待续的任务，暂时不能删除。");
    await this.#remove(agentId);
  }); }

  /** Only a complete snapshot removes instances. Losing visibility clears live fields. */
  async syncServerAgents(hostId: string, items: readonly ServerAgentInput[] | null): Promise<void> {
    assertHostId(hostId);
    const snapshot = items?.map(item => imported(hostId, item, item));
    return this.#mutate(async () => {
      const previous = [...this.#agents.values()].filter(a => a.server?.hostId === hostId);
      const next = snapshot ?? previous.map(a => imported(hostId, { agentId: a.server!.agentId!, name: a.name, avatar: a.avatar }));
      if (snapshot) await saveDisplay(this.options.dataRoot, hostId,
        snapshot.map(a => ({ agentId: a.server!.agentId!, name: a.name, avatar: a.avatar })));
      const wanted = new Set(next.map(a => a.id));
      for (const a of previous) if (!wanted.has(a.id)) {
        this.#agents.delete(a.id);
        this.#emit({ type: "removed", agentId: a.id });
      }
      for (const agent of next) {
        const old = this.#agents.get(agent.id);
        if (old && JSON.stringify(old) === JSON.stringify(agent)) continue;
        this.#agents.set(agent.id, agent);
        this.#emit({ type: old ? "updated" : "added", agent });
      }
    });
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

  async #remove(agentId: string): Promise<void> {
    assertAgentId(agentId);
    if (!this.#agents.has(agentId)) return;
    // Only a complete publication snapshot can remove an imported instance.
    assertMutable(this.#require(agentId));
    // Remove only this Agent's configuration; the shared bundle pool and all session ownership remain intact. A server Agent has no config directory.
    await removeAgentConfig(this.options.dataRoot, agentId);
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
  if (typeof hostId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(hostId)) throw new SpaceServiceError("INVALID_ARGUMENT", `Server id is not path-safe: ${String(hostId)}`);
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
  if (agent.server || agent.scope !== "global") throw new SpaceServiceError("NOT_GLOBAL", `Cannot create session under local Agent ${agentId}. Promote it to the global roster first.`);
  return agent;
}

export async function listLocalAgents(roster: Pick<RosterService, "list">, scope: Exclude<AgentScope, "global">): Promise<readonly AgentRecord[]> {
  if (!validScope(scope) || typeof scope !== "object") throw new SpaceServiceError("INVALID_ARGUMENT", "A Space or session scope is required.");
  return (await roster.list({ scope: "all" })).filter(agent => sameScope(agent.scope, scope));
}
