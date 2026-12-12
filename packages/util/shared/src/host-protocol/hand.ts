/**
 * 「手」和种子 Agent 的协议类型（设计：agent-core-seed-and-hand.md 第 7、8、10 节）。
 * 只有线上的数据形状，不带 Node、Electron 或传输对象。接口版本见 `host.hello`。
 */
import type { RuntimeJsonValue } from "../runtime-v2/host-dto";
import type { PermissionMode, ApprovalReason, ApprovalResourceSummary, GrantSuggestion, GrantLifetime } from "../runtime-v2/permission";
import type { RuntimeAgentMode } from "../runtime-v2/runtime";

/** 服务器的两种形态：配了模型是完整 Agent，没配是手。 */
export type HostRole = "hand" | "agent";
export type HostPlatform = { readonly os: string; readonly arch: string };

/** `host.describe` 的 `capabilities`。 */
export type HostDescribeCapabilities = {
  readonly terminal: boolean;
  readonly gitReview: boolean;
  readonly browser: boolean;
  /** 这台服务器会回应 `hand.*`。 */
  readonly hand?: boolean;
  /** 这台服务器会回应 `sessions.panel`。 */
  readonly panels?: boolean;
};

export type HostDescribeResult = {
  readonly state: "ready" | "draining" | "blocked";
  readonly workspaces: readonly { readonly id: string; readonly name: string; readonly path: string }[];
  /** 没配模型时是空列表。 */
  readonly models: readonly { readonly id: string; readonly provider: string; readonly name: string }[];
  /** 没配模型时没有这个字段。 */
  readonly defaultModel?: string;
  readonly role: HostRole;
  /** 服务器的显示名字，默认取主机名。 */
  readonly hostName: string;
  readonly platform: HostPlatform;
  readonly capabilities: HostDescribeCapabilities;
};

/**
 * 一次调用发生在哪台服务器上的哪个工具。审批请求和工具调用的投影都带它，
 * 界面用 `tool` 按原工具的样子显示，用 `serverName` 加服务器标签。
 */
export type HandOrigin = {
  readonly serverId: string;
  readonly serverName: string;
  /** 服务器上的原工具名（不带前缀）。 */
  readonly tool: string;
};

// ---- hand.tools ----

export type HandToolEffect = {
  readonly capabilityId: string;
  readonly mode: "read" | "write" | "execute" | "use";
  readonly resourceScope: string | null;
};

export type HandToolConcurrency = "exclusive" | "read-only" | "declared-safe";

/** 一个远端工具。参数格式、效果、并发属性、模式都是服务器上那个工具自己的，桌面端原样照搬。 */
export type HandToolDescriptor = {
  readonly name: string;
  readonly pluginId: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, RuntimeJsonValue>>;
  readonly effects: readonly HandToolEffect[];
  readonly modes: readonly RuntimeAgentMode[];
  readonly concurrency: HandToolConcurrency;
  readonly sensitiveArgumentPaths: readonly string[];
};

export type HandToolsResult = {
  readonly hostName?: string;
  readonly platform?: HostPlatform;
  /** 整份清单的摘要值：对比它就知道清单变没变。 */
  readonly digest: string;
  /** 服务器的命令沙箱能不能用（读沙箱服务的 `status("tool")`）。 */
  readonly sandbox: boolean;
  readonly workspaceRoot: string;
  readonly tools: readonly HandToolDescriptor[];
};

// ---- hand.evaluate ----

/** 手会话的引用：「设备 + 桌面会话 id」。设备由连接认证给出，所以线上只带桌面会话 id。 */
export type HandSessionParams = { readonly sessionId: string };

export type HandEvaluateParams = HandSessionParams & {
  readonly callId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, RuntimeJsonValue>>;
  /** 出借方按连接上限收紧权限。 */
  readonly permissionMode: PermissionMode;
};

export const HAND_EVALUATION_TTL_MS = 3 * 60 * 60 * 1000;
export type HandEvaluation = {
  readonly evaluationId: string;
  readonly digest: string;
  readonly expiresAt: number;
  readonly workspaceRoot: string;
  readonly arguments: HandEvaluateParams["arguments"];
};

export type HandEvaluateResult =
  | (HandEvaluation & { readonly decision: "allow" })
  | (HandEvaluation & {
      readonly decision: "ask";
      readonly reasons: readonly ApprovalReason[];
      readonly resources: readonly ApprovalResourceSummary[];
      readonly grantSuggestions: readonly GrantSuggestion[];
      readonly supportedLifetimes: readonly GrantLifetime[];
      /** 服务器没有沙箱时为 true，审批卡写明「这台服务器没有沙箱」。 */
      readonly noSandbox: boolean;
    })
  | { readonly decision: "deny"; readonly code: string; readonly message: string };

// ---- hand.call / hand.result / hand.cancel ----

export type HandDecision =
  | { readonly kind: "unneeded"; readonly digest: string }
  | { readonly kind: "manual" | "auto"; readonly digest: string; readonly askedAt: number; readonly decidedAt: number };

export type HandCallParams = HandEvaluateParams & {
  readonly turnId: string;
  readonly stepId: string;
  readonly agentRunId?: string;
  readonly evaluationId: string;
  readonly decision: HandDecision;
  /** 「本会话允许」：服务器把这次选中的授权建议记在手会话里，之后同类调用 `hand.evaluate` 直接回「允许」。 */
  readonly sessionGrant?: { readonly suggestionId: string };
};

export type HandToolStatus = "completed" | "failed" | "denied" | "aborted" | "outcome-unknown";

export type HandModelOutputBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "json"; readonly value: RuntimeJsonValue }
  | { readonly type: "artifact"; readonly artifact: HandArtifactRef; readonly label?: string };

/** 远程输出只按 outputId 经 hand.readOutput 读取。 */
export type HandArtifactRef = { readonly artifactId: string; readonly mediaType: string; readonly size: number; readonly sha256: string };

export type HandCallFailure = { readonly code: string; readonly message: string; readonly retryable: boolean; readonly fieldPath?: string };

export type HandCallResult = {
  readonly outputId?: string;
  readonly callId: string;
  /** 服务器上那个手会话的 id；取产物时用它当会话 id。 */
  readonly handSessionId: string;
  readonly status: HandToolStatus;
  readonly summary: string;
  readonly modelOutput: readonly HandModelOutputBlock[];
  readonly detail: readonly { readonly label: string; readonly value: RuntimeJsonValue }[];
  readonly artifacts: readonly HandArtifactRef[];
  readonly failure: HandCallFailure | null;
  readonly renderer: { readonly id: string; readonly schemaVersion: number; readonly props: RuntimeJsonValue } | null;
  readonly approvalMode?: "auto" | "manual" | "session";
  readonly approvalReason?: string | null;
};

export type HandCallResponse = HandCallResult | { readonly recheck: HandEvaluateResult };
export type HandReadOutputParams = HandSessionParams & { readonly id: string; readonly offset?: number; readonly length?: number };
export type HandReadOutputResult = { readonly text: string; readonly offset: number; readonly nextOffset: number; readonly eof: boolean };
export type HandResultParams = HandSessionParams & { readonly callId: string };
/** `found: false`：服务器不认识这个 callId（比如服务器重启过），桌面端把这次调用当作结果未知。 */
export type HandResultResponse = { readonly found: true; readonly result: HandCallResult } | { readonly found: false };

export type HandCancelParams = HandSessionParams & { readonly callId: string };
export type HandCancelResult = { readonly cancelled: boolean };

/** 走已有的 `host.observe` 通道（host 主题）。收到后重新调 `hand.tools`，对比摘要。 */
export type HandToolsChangedEvent = { readonly kind: "hand-tools-changed"; readonly digest: string };

/** 服务器等断线的设备重连的时间，超过就把那次执行中的调用作废成 `outcome-unknown`。 */
export const HAND_DISCONNECT_GRACE_MS = 30_000;
/** 手会话的权限上限默认值（服务器配置 `hand.permissionCeiling`）。 */
export const HAND_DEFAULT_PERMISSION_CEILING: PermissionMode = "default";
