import type { ModelKey } from "../model-config";
import type { ThinkingLevel } from "../model-thinking-profiles";
import type { SpaceRole, Unsubscribe } from "./common";

/** 名册里的 Agent（V1-02）。普通 Agent 的配置放在自写插件仓库的 `agents/<agentId>/`；内置引擎 Agent 没有该配置目录，这里存身份和模型选择。 */

/** 头像一共多少张（桌面端 `companions` 图表的张数，只追加不重排）。 */
export const AGENT_AVATAR_COUNT = 21;

/**
 * 给新 Agent 取头像号：在 1..AGENT_AVATAR_COUNT 里取已用次数最少的，一样少取小号。
 * `used` 里的 0（没分配）和越界值不计。
 */
export function nextAgentAvatar(used: readonly number[]): number {
  const counts = new Array<number>(AGENT_AVATAR_COUNT + 1).fill(0);
  for (const value of used) {
    if (Number.isInteger(value) && value >= 1 && value <= AGENT_AVATAR_COUNT) counts[value] += 1;
  }
  let best = 1;
  for (let avatar = 2; avatar <= AGENT_AVATAR_COUNT; avatar += 1) {
    if (counts[avatar] < counts[best]) best = avatar;
  }
  return best;
}

/** 对话里第 `ordinal` 个派出的子智能体（从 1 数）用几号头像；超过张数后从头再来。 */
export function subagentAvatarNumber(ordinal: number): number {
  return ((Math.max(1, Math.floor(ordinal)) - 1) % AGENT_AVATAR_COUNT) + 1;
}

/** `global`：在名册里；`{ space }`：只属于一个 Space；`{ session }`：只属于一条会话（普通会话进化长出来的）。 */
export type AgentScope = "global" | { readonly space: string } | { readonly session: string };

/** 怎么来的：用户新建、协调 Agent 新建、会话里进化长出来、从旧的全局配置搬来、应用内置、连接的服务器。 */
export type AgentOrigin = "user" | "coordinator" | "evolved" | "migrated" | "builtin" | "server";

/** Stable instance identity. The default harness continues to be named main. */
export const DEFAULT_AGENT_ID = "agt_main" as const;

/** 默认实例没有名册归属。当轮归属与当前归属不符时，不能提前开放新 Agent 的历史。 */
export function sessionAgentOwner(owner: string | null | undefined, turnOwner?: string): string | undefined {
  if (!owner || owner === DEFAULT_AGENT_ID) return undefined;
  return turnOwner === undefined || turnOwner === owner ? owner : undefined;
}

export const SERVER_AGENT_ID_PREFIX = "agt_peer_";

/** Display identity only. Authorize against a live pairing and the complete binding. */
export function serverAgentId(hostId: string, agentId: string = DEFAULT_AGENT_ID): string {
  return `${SERVER_AGENT_ID_PREFIX}${hostId.length}_${hostId}_${agentId}`;
}

export function serverAgentAddress(id: string) {
  if (!id.startsWith(SERVER_AGENT_ID_PREFIX)) return null;
  const rest = id.slice(SERVER_AGENT_ID_PREFIX.length);
  const start = rest.indexOf("_") + 1;
  const end = start + Number(rest.slice(0, start - 1));
  const hostId = rest.slice(start, end), agentId = rest.slice(end + 1);
  return /^[A-Za-z0-9_-]{1,100}$/.test(hostId) && /^agt_[A-Za-z0-9_-]{1,120}$/.test(agentId)
    && !agentId.startsWith(SERVER_AGENT_ID_PREFIX) && id === serverAgentId(hostId, agentId) ? { hostId, agentId } : null;
}

export function hostIdOfServerAgent(agentId: string): string | null {
  return serverAgentAddress(agentId)?.hostId ?? null;
}

export type AgentEngine = "claude-code" | "codex";
export interface AgentEngineModel {
  readonly model?: string;
  readonly effort?: string;
}

export const BUILTIN_ENGINE_AGENT_IDS = {
  "claude-code": "agt_claude-code",
  codex: "agt_codex",
} as const;

export function isEngineAgent(record: Pick<AgentRecord, "engine">): boolean {
  return record.engine !== undefined;
}

/** 模型存在 `agent.json`，不放进配置文件（V1-02 第 2 节）。`thinking` 为 null 表示用模型的默认档位。 */
export type AgentModelRef = {
  readonly model: ModelKey;
  readonly thinking: ThinkingLevel | null;
  /** 模型连接 id；只在这台电脑上有意义。ModelKey 已能定位模型时不用填。 */
  readonly connectionId?: string;
};

/** `agent.json` 的内容，也是名册服务对外的记录。 */
export type AgentRecord = {
  readonly schemaVersion: 1;
  /** 由服务按本次模型和引擎可用性投影，不写入 agent.json。 */
  readonly runnable?: boolean;
  /** `agt_` 开头的 id（内置引擎固定，其余默认随机），创建后不变；同时是它的 harness id。 */
  readonly id: string;
  readonly name: string;
  /** 一句话写它擅长什么。 */
  readonly description: string;
  /** 头像序号。 */
  readonly avatar: number;
  /** 本机 null 表示用默认模型。离线导入项的模型不可知，能否运行按在线 runnable 判断。 */
  readonly model: AgentModelRef | null;
  readonly scope: AgentScope;
  readonly origin: AgentOrigin;
  /** 导入项的来源地址。在线标记只反映本次发布，不能当成配对凭证。 */
  readonly server?: { readonly hostId: string; readonly agentId?: string; readonly online?: boolean };
  readonly engine?: AgentEngine;
  readonly engineModel?: AgentEngineModel;
  readonly createdAt: string;
  /** 变成全局的时间；从来是全局的（用户新建、迁移来的）没有。 */
  readonly promotedAt?: string;
};

export type AgentCreateInput = {
  readonly name: string;
  readonly description?: string;
  readonly avatar?: number;
  readonly model?: AgentModelRef | null;
  /** 默认 `global`。局部的由协调 Agent（Space 服务）或普通会话的进化流程创建。 */
  readonly scope?: AgentScope;
  /** 默认：`global` 时是 `user`。 */
  readonly origin?: AgentOrigin;
  /** 指定 id 用于「预留 Agent id」（普通会话进化时先预留）。不给就生成。 */
  readonly id?: string;
};

export type AgentPatch = {
  readonly engineModel?: AgentEngineModel;
  readonly name?: string;
  readonly description?: string;
  readonly avatar?: number;
  readonly model?: AgentModelRef | null;
};

/** 一个 Agent 的配置摘要（D2 填）：启用了哪些包、有哪些自己的文本。第一版只给名字清单。 */
export type AgentConfigSummary = {
  readonly bundles: readonly string[];
  readonly contextFiles: readonly string[];
};

export type AgentSpaceMembership = {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly sessionId: string;
  readonly role: Extract<SpaceRole, "worker">;
};

export type AgentSessionSummary = {
  readonly sessionId: string;
  readonly title?: string;
  readonly updatedAt: string;
  /** 在哪：单独聊（没有 spaceId），还是哪个 Space。 */
  readonly spaceId?: string;
};

/** 名册页的「详情」：身份、模型、配置摘要、名下的记录、在哪些 Space 里。 */
export type AgentDetail = {
  readonly agent: AgentRecord;
  readonly config: AgentConfigSummary;
  readonly spaces: readonly AgentSpaceMembership[];
  /** 最近的几条记录；全部记录用 `RosterService.sessionsOf` 分页读。 */
  readonly recentSessions: readonly AgentSessionSummary[];
};

/** 删除一个 Agent 之前要给用户看的影响：它在哪些 Space 里（会被移出）、名下有几条会话（保留，变成只读）。 */
export type AgentDeletePreview = {
  readonly spaces: readonly AgentSpaceMembership[];
  readonly sessionCount: number;
  /** 运行中、排队中或待续的会话。没有时可省略，任一非空均拒绝删除。 */
  readonly busySessionIds?: readonly string[];
};

export type RosterChange =
  | { readonly type: "added"; readonly agent: AgentRecord }
  | { readonly type: "updated"; readonly agent: AgentRecord }
  /** 局部变全局（「留下」）。 */
  | { readonly type: "promoted"; readonly agent: AgentRecord }
  | { readonly type: "removed"; readonly agentId: string };

export type RosterListOptions = {
  /** 默认只列全局，all 含局部，published 仅含可公布的本地全局实例，imported 仅含只读的外来记录。 */
  readonly scope?: "global" | "all" | "published" | "imported";
};

/**
 * 名册服务（全局，`space.roster`，实现在 `@actspace/roster`）。
 * 名册页只列全局的；局部 Agent 不出现在名册里，用户点一下才进（V1-02 第 6 节）。
 */
export interface RosterService {
  list(options?: RosterListOptions): Promise<readonly AgentRecord[]>;
  get(agentId: string): Promise<AgentRecord | null>;
  detail(agentId: string): Promise<AgentDetail | null>;
  create(input: AgentCreateInput): Promise<AgentRecord>;
  update(agentId: string, patch: AgentPatch): Promise<AgentRecord>;
  /** 在名册写队列中核对局部归属，避免更新中途被提升成全局成员。 */
  updateLocal(agentId: string, spaceId: string, patch: Pick<AgentPatch, "name" | "description" | "model">,
    apply: () => Promise<void>): Promise<AgentRecord>;
  /** 「留下」：scope 改成 global，记 `promotedAt`；`name` 给用户确认名字时改。 */
  promote(agentId: string, options?: { readonly name?: string }): Promise<AgentRecord>;
  /** 删除前的影响预览：在哪些 Space、名下几条会话。不存在抛 NOT_FOUND。 */
  previewDelete(agentId: string): Promise<AgentDeletePreview>;
  /** 删除；它名下的会话变回只读，在各个 Space 里的成员位置由 Space 服务移除。 */
  delete(agentId: string): Promise<void>;
  /** 局部 Agent 随它所属的 Space 或会话一起删（`agent.json` 和仓库里的 `agents/<agentId>/`）。返回删掉的 id。 */
  deleteLocal(scope: { readonly space: string } | { readonly session: string }): Promise<readonly string[]>;
  /** 这条会话属于哪个 Agent；没有归属（底座）返回 null。 */
  agentOfSession(sessionId: string): Promise<AgentRecord | null>;
  /**
   * 同上，但只查内存里的「会话 → Agent」对照表，不读文件。读权限的判断每次读文件都要经过，不能去读会话日志（V1-02 第 7 节）。
   * 没有归属或没登记过返回 undefined。
   */
  ownerOf(sessionId: string): string | undefined;
  /** 登记或更新对照表。`agentId` 为 null 表示回到底座。会话归属变化时由会话层调用。 */
  trackSession(sessionId: string, agentId: string | null): void;
  /** 一个 Agent 名下的会话，最新的在前，分页。 */
  sessionsOf(agentId: string, options?: { readonly limit?: number; readonly before?: string }): Promise<readonly AgentSessionSummary[]>;
  /** 名册变化（新增、删除、改名、变成全局）。名册页和新建会话的选择器用。 */
  observe(listener: (change: RosterChange) => void): Unsubscribe;
}
