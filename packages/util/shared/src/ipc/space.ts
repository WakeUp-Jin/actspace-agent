import type {
  AgentModelRef,
  AgentPatch,
  AgentScope,
  ChannelInput,
  RouteTargetsInput,
  SourceTestInput,
  SpaceChange,
  SpaceListChange,
  SpacePatch,
  SubscriptionInput,
  SubscriptionPatch,
  RosterChange,
  SpaceServiceErrorCode,
} from "../space/index";

// Space V1 的桌面端 IPC：名册（agents）、Space（spaces）、订阅（subscriptions）三个域共用的入参、结果信封和推送载荷。
// 服务的数据类型直接用 `@actspace/shared` 里 `space/` 下的；这里只放「渲染层怎么调」多出来的东西。

// ---------- 结果信封 ----------

/** 服务抛的 `SpaceServiceError` 的 `code`，加上两个只在桌面端出现的：Host 没起来、没预料到的错误。 */
export type SpaceCallErrorCode = SpaceServiceErrorCode | "UNAVAILABLE" | "INTERNAL";

export type SpaceCallFailure = { readonly ok: false; readonly code: SpaceCallErrorCode; readonly message: string };
export type SpaceCallSuccess<T> = { readonly ok: true; readonly value: T };
/** 三个域里每个 invoke 的返回：成功是 `{ ok: true, value }`，服务报错是 `{ ok: false, code, message }`（不抛）。 */
export type SpaceCallResult<T> = SpaceCallSuccess<T> | SpaceCallFailure;

const SPACE_CALL_ERROR_CODES: readonly SpaceCallErrorCode[] = Object.freeze([
  "NOT_IMPLEMENTED", "NOT_FOUND", "INVALID_ARGUMENT", "CONFLICT", "ARCHIVED", "NOT_MEMBER", "NOT_GLOBAL",
  "DELIVERY_FAILED", "SOURCE_UNKNOWN", "REPLY_NOT_ALLOWED", "BOARD_PERMISSION_DENIED", "UNAVAILABLE", "INTERNAL",
]);

export function isSpaceCallErrorCode(value: unknown): value is SpaceCallErrorCode {
  return typeof value === "string" && (SPACE_CALL_ERROR_CODES as readonly string[]).includes(value);
}

/** 渲染层 `api/` 拆开信封后抛的错：`code` 给界面判断（例如 ARCHIVED 就换提示），`message` 写给人看。 */
export class SpaceCallError extends Error {
  readonly code: SpaceCallErrorCode;
  constructor(code: SpaceCallErrorCode, message: string) {
    super(message);
    this.name = "SpaceCallError";
    this.code = code;
  }
}

export function isSpaceCallError(error: unknown, code?: SpaceCallErrorCode): error is SpaceCallError {
  return error instanceof SpaceCallError && (code === undefined || error.code === code);
}

/** 主进程把一次调用抛的错转成结果。运行时是动态加载的，`instanceof SpaceServiceError` 不可靠，所以按 `code` 字段识别。 */
export function toSpaceCallFailure(error: unknown): SpaceCallFailure {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "操作失败。";
  return { ok: false, code: isSpaceCallErrorCode(code) ? code : "INTERNAL", message };
}

// ---------- 新建会话带 Agent ----------

export type NewSessionAgentRefusal = { readonly code: Extract<SpaceCallErrorCode, "NOT_FOUND" | "NOT_GLOBAL">; readonly message: string };

/**
 * 新建会话时 `agentId` 能不能用：Agent 要在名册里（没删），而且是全局的（局部 Agent 要先「留下」）。
 * 命令行 Host 的 `refuseNewSession` 和桌面端的 `sessions.create` 用同一条规则；通过返回 `null`。
 */
export async function refuseNewSessionAgent(
  roster: { readonly get: (agentId: string) => Promise<{ readonly scope: AgentScope } | null | undefined> },
  agentId: string,
): Promise<NewSessionAgentRefusal | null> {
  const agent = await roster.get(agentId);
  if (!agent) return { code: "NOT_FOUND", message: `Agent ${agentId} is not in this Host's roster or was deleted.` };
  if (agent.scope !== "global") return { code: "NOT_GLOBAL", message: `Agent ${agentId} is a local Agent; promote it to the global roster before creating sessions for it.` };
  return null;
}

// ---------- agents ----------

export type AgentsListInput = {
  /** 默认只列全局的（名册页）；`all` 连局部的也列。 */
  readonly scope?: "global" | "all";
};

/** 界面新建 Agent 的表单：名字、说明、头像、模型。其余（scope、origin、id）由主进程定，界面不能指定。 */
export type AgentCreateRequest = {
  readonly name: string;
  readonly description?: string;
  readonly avatar?: number;
  readonly model?: AgentModelRef | null;
};
export type AgentUpdateRequest = { readonly agentId: string; readonly patch: AgentPatch };
/** 「留下」：局部 Agent 变全局；`name` 是用户确认后的名字。 */
export type AgentPromoteRequest = { readonly agentId: string; readonly name?: string };

/** 名册的推送：一项变化，或「重新读一遍」（Host 重启后订阅换了，之前的变化可能漏了）。 */
export type AgentsPush = { readonly type: "change"; readonly change: RosterChange } | { readonly type: "resync" };

// ---------- spaces ----------

export type SpaceUpdateRequest = { readonly spaceId: string; readonly patch: SpacePatch };
/** 用户把一个全局 Agent 拉进 Space（`addedBy` 固定是 `user`，界面不传）。 */
export type SpaceMemberAddRequest = { readonly spaceId: string; readonly agentId: string };
export type SpaceServerModeRequest = { readonly spaceId: string; readonly agentId: string; readonly mode: "agent" | "hand" };
type SpaceMemberTarget = { readonly spaceId: string; readonly agentId: string };
export type SpaceSendMemberRequest = SpaceMemberTarget & { readonly input: string; readonly requestId: string };
export type SpaceStopMemberRequest = SpaceMemberTarget & { readonly callId?: string };
export type SpaceSetMemberPermissionRequest = SpaceMemberTarget & {
  readonly permissionMode: import("../runtime-v2/permission").PermissionMode;
  readonly version: number;
};
/** Within one Space the view is the local session or the remote membership, never the execution session. */
export type SpaceMarkViewedRequest = { readonly spaceId: string; readonly viewId: string };
export type SpaceMemberRemoveRequest = { readonly spaceId: string; readonly agentId: string };
export type SpaceMessagesRequest = { readonly spaceId: string; readonly before?: number; readonly limit?: number };
/** 库里一个文件：`path` 是 `SpaceLibraryEntry.path`（绝对路径）；主进程只接受这个 Space 交付记录里有的路径，界面传来的其他路径一律拒绝。 */
export type SpaceLibraryFileRequest = { readonly spaceId: string; readonly path: string };
export type SpaceKeepDismissRequest = { readonly spaceId: string; readonly agentId: string };

/** Space 列表的推送。 */
export type SpaceListPush = { readonly type: "change"; readonly change: SpaceListChange } | { readonly type: "resync" };
/** 一个被观察的 Space 的推送；`resync` 时重新调 `observe` 取现状。 */
export type SpacePush =
  | { readonly spaceId: string; readonly type: "change"; readonly change: SpaceChange }
  | { readonly spaceId: string; readonly type: "resync" };

// ---------- subscriptions ----------

export type SubscriptionCreateRequest = { readonly spaceId: string; readonly input: SubscriptionInput };
export type SubscriptionUpdateRequest = { readonly spaceId: string; readonly subscriptionId: string; readonly patch: SubscriptionPatch };
export type SubscriptionDeleteRequest = { readonly spaceId: string; readonly subscriptionId: string };
export type SubscriptionTestRequest = { readonly source: string; readonly input: SourceTestInput };
export type ChannelSaveRequest = ChannelInput;
export type ChannelRouteTargetsRequest = RouteTargetsInput;
export type SubscriptionProposalDecision =
  | { readonly decision: "reject" }
  | { readonly decision: "approve"; readonly subscription: SubscriptionInput };
export type SubscriptionProposalDecideRequest = {
  readonly spaceId: string;
  readonly proposalId: string;
  readonly decision: SubscriptionProposalDecision;
};
