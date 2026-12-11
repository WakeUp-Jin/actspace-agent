import type { MainAgentInbox } from "@actspace/agent";
import type { ApprovalDecision, ApprovalRequest, RuntimeAgentMode, RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { HostConnectionState, HostEvent, HostMethod } from "@actspace/shared/host-protocol";

/** 运行器写的那条本机成员会话：和循环用的是同一种句柄。 */
export type RemoteSession = ConstructorParameters<typeof MainAgentInbox>[0];
export type RemotePermissionMode = "default" | "auto-review" | "full-access";
export type RemoteRunReason = "completed" | "aborted" | "failed";

/** 和 `AgentLoop.runTurn` 的返回一致：Space 用 `finalText` 写给协调 Agent 的结果通知。 */
export type RemoteTurnResult = {
  readonly agentRunId: string;
  readonly turnId: string;
  readonly reason: RemoteRunReason;
  readonly steps: number;
  readonly finalText: string;
  readonly error?: string;
};

/** 实时通道的事件：形状同 `AgentLoopLiveEvent` 里运行器用到的那几种。 */
export type RemoteLiveEvent = {
  readonly kind: "assistant-delta" | "reasoning-delta" | "run-state" | "tool-prepared" | "tool-started" | "tool-finished" | "inbox-claimed";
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
  readonly result?: { readonly status: "completed" | "failed" | "denied" | "aborted" | "outcome-unknown"; readonly [field: string]: unknown };
  readonly resultEventId?: string;
  readonly failure?: { readonly kind: string; readonly message: string; readonly retryable: boolean };
  readonly source?: string;
  readonly workspaceRoot?: string;
};

/**
 * 远程运行器要的服务器能力，由桌面主进程提供（Host 服务 `remote-runner.server-port`）。
 * 运行器不碰连接本身：状态、调用、事件、重连通知都从这里来。
 */
export interface RemoteServerPort {
  /** 这台服务器的连接状态；设置里没有它返回 undefined。读内存。 */
  status(hostId: string): HostConnectionState | undefined;
  /** 在服务器上调一个 Host 方法；连不上时 reject。 */
  call(hostId: string, method: HostMethod, params: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** 服务器推来的事件（`host.event`），所有服务器的都在这里，按 `hostId` 过滤。 */
  subscribe(listener: (hostId: string, event: HostEvent) => void): () => void;
  /** 某台服务器的连接状态变了（连上、断开、移除）。 */
  onStatusChange(listener: (hostId: string) => void): () => void;
}

export type RemoteApprovalPort = {
  /** 现有的审批通道（Host 的 approvalBroker）；没有就留给服务器自己超时。 */
  readonly broker?: (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>;
};

export type RemotePrompt = {
  /** 接在服务器系统提示后面的文字（`spaceContext.system`）。 */
  readonly system?: string;
  /** 放在这一轮输入前面的看板通知；内容没变就不给（`spaceContext.notices`）。 */
  readonly notices?: string;
};

export type RemoteSupplementPort = {
  has(): boolean;
  claim(): Promise<readonly { readonly id: string; readonly content: RuntimeJsonValue }[]>;
};

export type RemoteTurnInput = {
  readonly session: RemoteSession;
  readonly port: RemoteServerPort;
  readonly hostId: string;
  /** 设置里这台服务器的名字，审批卡上的服务器标签用。 */
  readonly hostName?: string;
  readonly agentRunId: string;
  readonly messageId: string;
  /** 这一轮的输入（已拆掉 composer 的包装）。 */
  readonly content: RuntimeJsonValue;
  readonly wake: boolean;
  readonly mode?: RuntimeAgentMode;
  readonly signal: AbortSignal;
  readonly cwd: string;
  readonly agentId?: string;
  /** 所属 Space（`sessions.create` 的 `spaceMember`），第一次建服务器会话时用。 */
  readonly space?: { readonly spaceId: string; readonly spaceName: string };
  /** 一轮开始时读一次，带到服务器（`sessions.update`）。 */
  readonly permissionMode: () => RemotePermissionMode;
  readonly prompt?: () => Promise<RemotePrompt | undefined>;
  readonly supplements?: RemoteSupplementPort;
  readonly live?: (event: RemoteLiveEvent) => void;
  readonly approval?: RemoteApprovalPort;
  /** 停止后等服务器确认的时间，默认 10 秒。 */
  readonly cancelWaitMs?: number;
  /** 等事件的间隔上限，默认 1 秒（测试可调小）。 */
  readonly pollMs?: number;
};
