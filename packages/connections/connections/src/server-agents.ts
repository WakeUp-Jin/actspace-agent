import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { serverAgentId, hostIdOfServerAgent } from "@actspace/shared";
import type { AgentModelRef, SpaceDetail, SpaceSessionContext, SpaceSummary } from "@actspace/shared";
import { HOST_LIMITS } from "@actspace/shared/host-protocol";
import type { DeskCall, DeskPendingResult, HostConnection, HostConnectionState, HostDescribeResult, HostEvent, HostMethod } from "@actspace/shared/host-protocol";
import type { RemoteHandDirectory } from "./hand-directory.js";
import type { RemoteHostRegistry } from "./registry.js";
import { releaseWatch } from "./forward-ownership.js";

/**
 * 服务器 Agent 在入口服务的接线（服务器 Agent 设计第 4、6、7、9、10、11、12 节）：
 * - 名册：服务器增删、角色变化时写服务器 Agent；
 * - 反向通道：服务器上的 Space 工具发来的调用交给 Space，再 `desk.reply`；连上时拉 `desk.pending`；
 * - 连回来：叫醒信箱里有信的成员；
 * - 两个 Host 端口：给远程运行器（连接状态、调用、事件）和给 Space（服务器状态、往服务器发文件）；
 * - 手的 Space 成员：告诉手的目录哪些 Space 把哪台服务器当手用，协调 Agent 按它筛手的工具。
 *
 * 连接插件不依赖 Space、名册、远程运行器这几个包，这里的接口按用到的方法写成结构类型；真实实现在 Host 里。
 */

/** Host 服务 id：远程运行器的服务器端口、Space 的服务器端口（和 `@actspace/remote-runner`、`@actspace/space` 里的是同一个）。 */
export const REMOTE_SERVER_PORT_ID = "remote-runner.server-port";
export const SPACE_SERVER_PORT_ID = "space.server-port";

const MEMBER_SESSION_PREFIX = "spm-";
const FILE_BYTES = HOST_LIMITS.fileBytes;
const CHUNK_BYTES = HOST_LIMITS.chunkBytes;
const SEEN_CALLS = 500;

export type ServerAgentRoster = {
  upsertServerAgent(input: { readonly hostId: string; readonly name: string; readonly model: AgentModelRef | null }): Promise<unknown>;
  syncServerAgents(servers: readonly { readonly hostId: string; readonly name: string; readonly model: AgentModelRef | null }[]): Promise<void>;
};

export type ServerAgentSpaces = {
  list(): Promise<readonly SpaceSummary[]>;
  get(spaceId: string): Promise<SpaceDetail | null>;
  observe(spaceId: string, listener: (change: { readonly type: string }) => void): () => void;
  observeAll(listener: (change: { readonly type: string }) => void): () => void;
  sessionContext(sessionId: string): SpaceSessionContext | undefined;
  wakeServerMembers(hostId: string): Promise<number>;
  receiveServerFile(input: { readonly sessionId: string; readonly name: string; readonly size: number; readonly sha256: string; readonly description?: string; readonly chunks: AsyncIterable<Uint8Array> }): Promise<{ readonly path: string }>;
};

/** 本机入口（`local.entrance`）：给成员会话发口令，再按口令以成员身份调 Space 的操作，和外部引擎走同一条路。 */
export type ServerAgentEntrance = {
  readonly address: string;
  issueToken(sessionId: string): { readonly token: string; revoke(): void };
};

export type ServerAgentServices = {
  readonly roster?: ServerAgentRoster;
  readonly space?: ServerAgentSpaces;
  readonly entrance?: ServerAgentEntrance;
};

export type ServerAgentsOptions = {
  readonly services: () => ServerAgentServices;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
};

/** 远程运行器要的服务器端口（形状同 `@actspace/remote-runner` 的 `RemoteServerPort`）。 */
export type RemoteServerPortShape = {
  status(hostId: string): HostConnectionState | undefined;
  call(hostId: string, method: HostMethod, params: Readonly<Record<string, unknown>>): Promise<unknown>;
  subscribe(listener: (hostId: string, event: HostEvent) => void): () => void;
  onStatusChange(listener: (hostId: string) => void): () => void;
};

/** Space 要的服务器端口（形状同 `@actspace/space` 的 `SpaceServerPort`）。 */
export type SpaceServerPortShape = {
  status(hostId: string): { readonly state: HostConnectionState; readonly spaceMember: boolean } | undefined;
  sendFile(input: { readonly hostId: string; readonly spaceId: string; readonly spaceName: string; readonly memberSessionId: string; readonly filePath: string; readonly name: string; readonly description?: string }): Promise<{ readonly path: string }>;
};

/** 回给服务器的错误：`code` 和 `message` 原样给到服务器上的工具。 */
class DeskFailure extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const firstLine = (text: string) => text.split("\n")[0]!.slice(0, 500);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** 服务器模型转成名册里显示用的引用；没配模型（手）是 null。 */
export function serverModelRef(describe: HostDescribeResult): AgentModelRef | null {
  if (describe.role === "hand") return null;
  const model = describe.models.find(item => item.id === describe.defaultModel);
  if (model === undefined) return null;
  return { model: `${model.provider.replace(/:/g, "-")}:${model.id}` as AgentModelRef["model"], thinking: null };
}

export class ServerAgents {
  readonly #options: ServerAgentsOptions;
  #registry: RemoteHostRegistry | undefined;
  #directory: RemoteHandDirectory | undefined;
  #detach: Array<() => void> = [];
  readonly #states = new Map<string, HostConnectionState>();
  readonly #statusListeners = new Set<(hostId: string) => void>();
  readonly #seen = new Set<string>();
  readonly #handSpaces = new Map<string, ReadonlySet<string>>();
  #spaceWatchers: Array<() => void> = [];
  #profileReady = false;
  #queue: Promise<unknown> = Promise.resolve();
  #disposed = false;

  constructor(options: ServerAgentsOptions) { this.#options = options; }

  /** 远程运行器的服务器端口。运行时先于连接表启动，连接表接上之前它看到的是空的。 */
  remoteServerPort(): RemoteServerPortShape {
    return {
      status: hostId => this.#connection(hostId)?.state,
      call: async (hostId, method, params) => {
        const registry = this.#registry;
        if (!registry) throw new Error("Host is offline");
        const send = () => registry.call(hostId, method, params);
        if (method !== "sessions.unobserve" && method !== "host.unobserve") return send();
        const link = registry.generation(hostId);
        return releaseWatch(() => !this.#disposed && link !== undefined && registry === this.#registry &&
          registry.generation(hostId) === link, send);
      },
      subscribe: listener => this.#registry?.subscribeEvents(listener) ?? (() => undefined),
      onStatusChange: listener => { this.#statusListeners.add(listener); return () => { this.#statusListeners.delete(listener); }; },
    };
  }

  /** Space 的服务器端口。 */
  spaceServerPort(): SpaceServerPortShape {
    return {
      status: hostId => {
        const connection = this.#connection(hostId);
        return connection === undefined ? undefined : { state: connection.state, spaceMember: this.#directory?.describe(hostId)?.capabilities.spaceMember === true };
      },
      sendFile: input => this.#sendFile(input),
    };
  }

  /** 手的目录问：哪些 Space 把这台服务器当手用。 */
  handSpacesOf(hostId: string): readonly string[] { return [...(this.#handSpaces.get(hostId) ?? [])]; }

  attach(registry: RemoteHostRegistry, directory: RemoteHandDirectory): void {
    this.#registry = registry;
    this.#directory = directory;
    directory.setHandSpaces(hostId => this.handSpacesOf(hostId));
    for (const connection of registry.list()) if (connection.hostId) this.#states.set(connection.hostId, connection.state);
    this.#detach.push(registry.subscribe(() => this.#onConnections()));
    this.#detach.push(registry.subscribeEvents((hostId, event) => this.#onEvent(hostId, event)));
    this.#detach.push(directory.subscribe(() => this.#enqueue(() => this.#reconcileRoster())));
  }

  /** Host 启动好（含重启后）：补齐名册、重建手的成员索引、叫醒已连上的服务器的成员、拉没答的调用。 */
  profileReady(): void {
    if (this.#profileReady) return;
    this.#profileReady = true;
    this.#enqueue(async () => {
      await this.#reconcileRoster();
      await this.#refreshHandSpaces();
      for (const connection of this.#registry?.list() ?? []) if (connection.hostId && connection.state === "connected") await this.#onConnected(connection.hostId);
    });
  }

  /** Host 即将关闭：旧的 Space 服务马上失效，先放掉订阅。 */
  profileClosing(): void {
    this.#profileReady = false;
    this.#unwatchSpaces();
  }

  dispose(): void {
    this.#disposed = true;
    this.#unwatchSpaces();
    for (const stop of this.#detach.splice(0)) stop();
    this.#statusListeners.clear();
  }

  #connection(hostId: string): HostConnection | undefined {
    return this.#registry?.list().find(connection => connection.hostId === hostId && hostId !== "");
  }

  #enqueue(task: () => Promise<void>): void {
    if (this.#disposed) return;
    this.#queue = this.#queue.then(task).catch(error => this.#options.log?.("server agents task failed", { error: error instanceof Error ? error.message : String(error) }));
  }

  // ---------- 连接变化 ----------

  #onConnections(): void {
    const registry = this.#registry;
    if (registry === undefined) return;
    const now = new Map<string, HostConnectionState>();
    for (const connection of registry.list()) if (connection.hostId) now.set(connection.hostId, connection.state);
    const changed: string[] = [];
    const connected: string[] = [];
    for (const [hostId, state] of now) {
      if (this.#states.get(hostId) === state) continue;
      changed.push(hostId);
      if (state === "connected") connected.push(hostId);
    }
    for (const hostId of this.#states.keys()) if (!now.has(hostId)) changed.push(hostId);
    this.#states.clear();
    for (const [hostId, state] of now) this.#states.set(hostId, state);
    for (const hostId of changed) for (const listener of [...this.#statusListeners]) { try { listener(hostId); } catch { /* observer */ } }
    this.#enqueue(() => this.#reconcileRoster());
    if (this.#profileReady) for (const hostId of connected) this.#enqueue(() => this.#onConnected(hostId));
  }

  /** 连上（含连回来）：先答断线期间没答的调用，再叫醒信箱里有信的成员。 */
  async #onConnected(hostId: string): Promise<void> {
    try {
      const pending = await this.#registry!.call(hostId, "desk.pending", {}) as DeskPendingResult;
      for (const call of pending.calls ?? []) void this.#handleCall(hostId, call);
    } catch { /* 老服务器没有这个方法，或者又断了：下一次连上再拉 */ }
    const space = this.#options.services().space;
    if (space === undefined) return;
    try { await space.wakeServerMembers(hostId); }
    catch (error) { this.#options.log?.("wake server members failed", { hostId, error: error instanceof Error ? error.message : String(error) }); }
  }

  // ---------- 名册 ----------

  /** 名册跟着服务器列表走：补齐缺的、删掉设置里已经没有的，再按最近一次 `host.describe` 更新名字和角色。 */
  async #reconcileRoster(): Promise<void> {
    const registry = this.#registry, roster = this.#options.services().roster;
    if (registry === undefined || roster === undefined || !this.#profileReady) return;
    const servers = registry.list().filter(connection => connection.hostId !== "").map(connection => ({ hostId: connection.hostId, name: connection.name, model: this.#modelOf(connection.hostId) }));
    await roster.syncServerAgents(servers);
    // 没读到过这台服务器的描述就不动它的记录（连不上时用上次的）。
    for (const server of servers) if (this.#directory?.describe(server.hostId) !== undefined) await roster.upsertServerAgent(server);
  }

  #modelOf(hostId: string): AgentModelRef | null {
    const describe = this.#directory?.describe(hostId);
    return describe === undefined ? null : serverModelRef(describe);
  }

  // ---------- 手的 Space 成员 ----------

  #unwatchSpaces(): void {
    for (const stop of this.#spaceWatchers.splice(0)) { try { stop(); } catch { /* the service is gone */ } }
  }

  /** 重读每个 Space 的成员，找出把服务器当手用的；变了就让手的目录推一次变化。 */
  async #refreshHandSpaces(): Promise<void> {
    const space = this.#options.services().space;
    if (space === undefined || !this.#profileReady) return;
    const next = new Map<string, Set<string>>();
    const summaries = await space.list();
    for (const summary of summaries) {
      if (summary.state !== "active") continue;
      const detail = await space.get(summary.id).catch(() => null);
      for (const member of detail?.members ?? []) {
        if (member.location !== "server" || member.serverMode !== "hand") continue;
        const hostId = hostIdOfServerAgent(member.agentId);
        if (hostId === null) continue;
        let spaces = next.get(hostId);
        if (spaces === undefined) { spaces = new Set(); next.set(hostId, spaces); }
        spaces.add(summary.id);
      }
    }
    const changed = !sameIndex(this.#handSpaces, next);
    this.#handSpaces.clear();
    for (const [hostId, spaces] of next) this.#handSpaces.set(hostId, spaces);
    this.#watchSpaces(space, summaries);
    if (changed) this.#directory?.touch();
  }

  #watchSpaces(space: ServerAgentSpaces, summaries: readonly SpaceSummary[]): void {
    this.#unwatchSpaces();
    const refresh = () => this.#enqueue(() => this.#refreshHandSpaces());
    this.#spaceWatchers.push(space.observeAll(refresh));
    for (const summary of summaries) this.#spaceWatchers.push(space.observe(summary.id, change => { if (change.type === "members-changed" || change.type === "space-changed") refresh(); }));
  }

  // ---------- 反向通道 ----------

  #onEvent(hostId: string, event: HostEvent): void {
    const value = event.value as { kind?: unknown; calls?: unknown } | null;
    if (value?.kind !== "desk-calls" || !Array.isArray(value.calls)) return;
    for (const call of value.calls as DeskCall[]) void this.#handleCall(hostId, call);
  }

  async #handleCall(hostId: string, call: DeskCall): Promise<void> {
    const key = `${hostId}:${call.callId}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    if (this.#seen.size > SEEN_CALLS) this.#seen.delete(this.#seen.values().next().value as string);
    let reply: Record<string, unknown>;
    try {
      reply = { callId: call.callId, result: await this.#execute(hostId, call) ?? null };
    } catch (error) {
      const failure = error instanceof DeskFailure ? error : isCoded(error) ? new DeskFailure(error.code, error.message) : new DeskFailure("INTERNAL", firstLine(error instanceof Error ? error.message : String(error)));
      reply = { callId: call.callId, error: { code: failure.code, message: failure.message } };
    }
    try { await this.#registry?.call(hostId, "desk.reply", reply); }
    catch (error) { this.#options.log?.("desk reply failed", { hostId, callId: call.callId, error: error instanceof Error ? error.message : String(error) }); }
  }

  /** 认出发起调用的成员：远程会话编号对应本机成员会话，而且那个成员必须是这台服务器自己的 Agent，不信任参数里的任何身份。 */
  #memberSession(hostId: string, remoteSessionId: string): string {
    if (!remoteSessionId.startsWith(MEMBER_SESSION_PREFIX)) throw new DeskFailure("NOT_MEMBER", "这条会话不是 Space 成员会话。");
    const localId = remoteSessionId.slice(MEMBER_SESSION_PREFIX.length);
    const info = this.#options.services().space?.sessionContext(localId);
    if (info === undefined || info.self.agentId !== serverAgentId(hostId)) throw new DeskFailure("NOT_MEMBER", "这条会话不属于这台服务器的成员。");
    return localId;
  }

  async #execute(hostId: string, call: DeskCall): Promise<unknown> {
    const sessionId = this.#memberSession(hostId, call.sessionId);
    const params = isRecord(call.params) ? call.params : {};
    switch (call.method) {
      case "space.message": return this.#entrance(sessionId, "space.message", params);
      case "space.board": return this.#entrance(sessionId, "space.board.read", params);
      case "space.boardUpdate": {
        const { op, ...rest } = call.params;
        const method = op === "update_task" ? "space.board.update-task" : op === "post_notice" ? "space.board.post-notice" : op === "withdraw_notice" ? "space.board.withdraw-notice" : undefined;
        if (method === undefined) throw new DeskFailure("INVALID_ARGUMENT", "op 只能是 update_task、post_notice 或 withdraw_notice。");
        return this.#entrance(sessionId, method, rest);
      }
      case "space.receiveFile": return this.#receiveFile(hostId, call.sessionId, sessionId, params);
      default: throw new DeskFailure("UNKNOWN_METHOD", "未知方法");
    }
  }

  async #entrance(sessionId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    const entrance = this.#options.services().entrance;
    if (entrance === undefined) throw new DeskFailure("UNAVAILABLE", "电脑上的 Space 入口还没有启动。");
    const { token, revoke } = entrance.issueToken(sessionId);
    try { return await entranceCall(entrance.address, token, method, params); }
    finally { revoke(); }
  }

  async #receiveFile(hostId: string, remoteSessionId: string, sessionId: string, params: Record<string, unknown>): Promise<unknown> {
    const space = this.#options.services().space;
    if (space === undefined) throw new DeskFailure("UNAVAILABLE", "Space 还没有启动。");
    const { artifactId, name, size, sha256: digest, description } = params;
    if (typeof artifactId !== "string" || typeof name !== "string" || typeof digest !== "string" || !Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > FILE_BYTES || (description !== undefined && typeof description !== "string"))
      throw new DeskFailure("INVALID_ARGUMENT", "文件参数不正确。");
    const registry = this.#registry!;
    const total = size as number;
    async function* chunks(): AsyncGenerator<Uint8Array> {
      let offset = 0;
      while (offset < total) {
        const part = await registry.call(hostId, "artifacts.read", { sessionId: remoteSessionId, artifactId, offset, length: Math.min(CHUNK_BYTES, total - offset) }) as { data: string; sha256: string };
        const bytes = Buffer.from(part.data, "base64");
        if (bytes.length === 0 || bytes.length > total - offset || sha256(bytes) !== part.sha256) throw new DeskFailure("INTEGRITY", "文件分块校验失败。");
        offset += bytes.length;
        yield bytes;
      }
    }
    const result = await space.receiveServerFile({ sessionId, name, size: total, sha256: digest, ...(description === undefined ? {} : { description: description as string }), chunks: chunks() });
    return { path: result.path };
  }

  // ---------- 电脑 → 服务器的文件 ----------

  async #sendFile(input: Parameters<SpaceServerPortShape["sendFile"]>[0]): Promise<{ readonly path: string }> {
    const registry = this.#registry;
    if (registry === undefined) throw new Error("服务器连不上。");
    const { hostId } = input;
    const remoteId = `${MEMBER_SESSION_PREFIX}${input.memberSessionId}`;
    const bytes = await readFile(input.filePath);
    if (bytes.length > FILE_BYTES) throw new Error("文件超过 20 MiB。");
    // 成员会话在服务器上第一次出现可能就是这次发文件：和远程运行器同一个固定编号，建过就接着用。
    const describe = await registry.call(hostId, "host.describe", {}) as { workspaces?: readonly { id: string }[] };
    const workspaceId = describe.workspaces?.[0]?.id;
    if (workspaceId === undefined) throw new Error("服务器没有发布工作区。");
    try {
      await registry.call(hostId, "sessions.create", { sessionId: remoteId, workspaceId, agentForm: "agent", spaceMember: { spaceId: input.spaceId, spaceName: input.spaceName } });
    } catch (error) {
      try { await registry.call(hostId, "sessions.page", { sessionId: remoteId }); } catch { throw error; }
    }
    const begin = await registry.call(hostId, "uploads.begin", { sessionId: remoteId, name: input.name, size: bytes.length, sha256: sha256(bytes) }) as { id: string; offset: number; complete: boolean };
    if (!begin.complete) {
      for (let offset = Number.isSafeInteger(begin.offset) ? begin.offset : 0; offset < bytes.length; offset += CHUNK_BYTES) {
        const chunk = bytes.subarray(offset, offset + CHUNK_BYTES);
        await registry.call(hostId, "uploads.write", { sessionId: remoteId, uploadId: begin.id, offset, data: chunk.toString("base64"), sha256: sha256(chunk) });
      }
      await registry.call(hostId, "uploads.finish", { sessionId: remoteId, uploadId: begin.id });
    }
    const placed = await registry.call(hostId, "files.place", { uploadId: begin.id, sessionId: remoteId, name: input.name }) as { path: string };
    return { path: placed.path };
  }
}

function sameIndex(a: ReadonlyMap<string, ReadonlySet<string>>, b: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (a.size !== b.size) return false;
  for (const [hostId, spaces] of a) {
    const other = b.get(hostId);
    if (other === undefined || other.size !== spaces.size || [...spaces].some(id => !other.has(id))) return false;
  }
  return true;
}

function isCoded(error: unknown): error is { readonly code: string; readonly message: string } {
  return error instanceof Error && typeof (error as { code?: unknown }).code === "string";
}

/** 本机入口的一次调用（一行 JSON 进、一行 JSON 出，和 `actspace` 命令用的是同一个协议）。 */
export function entranceCall(address: string, token: string, method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(address);
    const id = randomUUID();
    let buffer = "";
    let settled = false;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); fn(); };
    const timer = setTimeout(() => finish(() => reject(new DeskFailure("TIMEOUT", "Space 没有回应。"))), timeoutMs);
    socket.on("connect", () => { socket.write(`${JSON.stringify({ id, method, params, token })}\n`); });
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      let reply: { ok?: boolean; result?: unknown; error?: { code?: string; message?: string } };
      try { reply = JSON.parse(buffer.slice(0, newline)); } catch { finish(() => reject(new DeskFailure("INTERNAL", "Space 的回复格式不正确。"))); return; }
      finish(() => reply.ok === true ? resolve(reply.result) : reject(new DeskFailure(reply.error?.code ?? "INTERNAL", reply.error?.message ?? "Space 处理请求时出错。")));
    });
    socket.on("error", () => finish(() => reject(new DeskFailure("UNAVAILABLE", "连不上电脑上的 Space 入口。"))));
    socket.on("close", () => finish(() => reject(new DeskFailure("UNAVAILABLE", "Space 入口断开了。"))));
  });
}
