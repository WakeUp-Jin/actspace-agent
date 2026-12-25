import type { MainAgentInbox } from "@actspace/agent";
import type { EngineAvailability, EngineId, EngineProcess, EngineStartOptions } from "@actspace/engine-driver";
import type { ApprovalDecision, ApprovalRequest, RuntimeAgentMode, RuntimeJsonValue } from "@actspace/shared/runtime-v2";

/** 运行器写的那条会话：和循环用的是同一种句柄，类型从信箱的构造参数取，运行器不另依赖会话持久化包。 */
export type EngineSession = ConstructorParameters<typeof MainAgentInbox>[0];
export type EnginePermissionMode = "default" | "auto-review" | "full-access";
export type EngineRunReason = "completed" | "aborted" | "failed";

/** 和 `AgentLoop.runTurn` 的返回一致：Space 用 `finalText` 写给协调 Agent 的结果通知。 */
export type EngineTurnResult = {
  readonly agentRunId: string;
  readonly turnId: string;
  readonly reason: EngineRunReason;
  readonly steps: number;
  readonly finalText: string;
  /** 失败时 CLI 报错的第一行。 */
  readonly error?: string;
};

/** 实时通道的事件：形状同 `AgentLoopLiveEvent` 里运行器用到的那几种。 */
export type EngineLiveEvent = {
  readonly kind: "assistant-delta" | "run-state" | "tool-prepared" | "tool-started" | "tool-finished" | "inbox-claimed";
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId?: string;
  readonly requestId?: string;
  readonly messageId?: string;
  readonly message?: string;
  readonly model?: string;
  readonly callId?: string;
  readonly name?: string;
  readonly arguments?: RuntimeJsonValue;
  /** `tool-finished`：和 `tool/result` 日志同一份内容，界面据此收尾工具行（形状同 `AgentLoopLiveEvent`）。 */
  readonly result?: { readonly status: "completed" | "failed" | "denied" | "aborted" | "outcome-unknown"; readonly [field: string]: unknown };
  readonly resultEventId?: string;
  /** `run-state` 的 `failed`：失败原因（同 `AgentLoopLiveEvent`）。 */
  readonly failure?: { readonly kind: string; readonly message: string; readonly retryable: boolean };
  readonly source?: string;
  readonly parentSessionId?: string;
  readonly parentCallId?: string;
  readonly workspaceRoot?: string;
};

export type EngineApprovalPort = {
  /** 现有的审批通道（Host 的 approvalBroker）；没有就只能拒绝。 */
  readonly broker?: (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>;
  /** 「替我审批」：`reviewSessionAction` 包好的那一份；定不了就抛错或返回未批准，再交用户。 */
  readonly autoReview?: (input: { readonly callId: string; readonly model?: string; readonly workspaceRoot: string; readonly action: unknown; readonly signal: AbortSignal }) => Promise<{ readonly approved: boolean; readonly reason?: string | null }>;
  readonly timeoutMs?: number;
};

export type EnginePrompt = {
  /** 追加到引擎系统提示后面的文字。 */
  readonly system?: string;
  /** 放在这一轮输入前面的看板通知；内容没变就不给。 */
  readonly notices?: string;
  /** 这条会话要用 `actspace` 命令（有口令、有手册）。 */
  readonly commands: boolean;
};

export type EngineEntrance = {
  readonly address: string;
  readonly cliBinDir: string | undefined;
  issueToken(sessionId: string): { readonly token: string; revoke(): void };
};

export type EngineDriverPort = {
  readonly detect: (engine: EngineId) => Promise<EngineAvailability>;
  readonly start: (engine: EngineId, options: EngineStartOptions) => Promise<EngineProcess>;
  /** 测试用：假 CLI 的绝对路径。 */
  readonly command?: string;
};

export type EngineSupplementPort = {
  has(): boolean;
  claim(): Promise<readonly { readonly id: string; readonly content: RuntimeJsonValue }[]>;
};

export type EngineTurnInput = {
  readonly session: EngineSession;
  readonly engine: EngineId;
  readonly engineModel?: { readonly model?: string; readonly effort?: string };
  readonly agentRunId: string;
  readonly messageId: string;
  /** 这一轮的输入（已拆掉 composer 的包装）。 */
  readonly content: RuntimeJsonValue;
  readonly wake: boolean;
  readonly mode?: RuntimeAgentMode;
  readonly signal: AbortSignal;
  readonly cwd: string;
  /** 所属 Agent 的 id，写进审批请求。 */
  readonly agentId?: string;
  /** 会话当前的权限模式（含上限）。启动进程时读一次定引擎的档，之后引擎每次来问再读。 */
  readonly permissionMode: () => EnginePermissionMode;
  /** 模式变化的通知：正在等的审批按新模式重新处理。 */
  readonly subscribePermissionMode?: (listener: () => void) => () => void;
  /** 成员审批（替另一台电脑干活的会话）：模式变了不撤销正在等的请求。 */
  readonly memberApproval?: boolean;
  readonly prompt?: () => Promise<EnginePrompt | undefined>;
  readonly entrance?: EngineEntrance | undefined;
  readonly supplements?: EngineSupplementPort;
  readonly live?: (event: EngineLiveEvent) => void;
  readonly approval?: EngineApprovalPort;
  readonly driver?: EngineDriverPort;
};
