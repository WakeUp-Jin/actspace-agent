export type DesktopRuntimeRoots = {
  /** 主目录（`~/.actspace`）：产品数据，Runtime 的 `dataRoot`。 */
  readonly dataRoot: string;
  /** 桌面端目录（Electron `userData`）：只属于这台电脑上桌面外壳的东西。 */
  readonly desktopRoot: string;
  readonly sessionRoot: string;
  readonly logRoot: string;
  readonly tmpRoot: string;
  readonly defaultWorkspaceRoot: string;
  readonly workspaceRoot: string;
};

export type DesktopRuntimeApprovalRequest = {
  readonly id: string;
  readonly toolCallId?: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly summary: string;
  readonly reason: string;
  readonly riskLevel?: "low" | "medium" | "high";
  readonly approvalScope?: "browser_session";
  readonly executionEnvironment?: "sandbox" | "real";
  readonly sessionId: string;
  readonly agentRunId: string;
  /** The Agent that owns the Session; absent for a base session. */
  readonly ownerAgentId?: string;
  readonly createdAt: number;
  readonly grantSuggestions?: readonly import("@actspace/shared/runtime-v2").GrantSuggestion[];
  readonly supportedLifetimes?: readonly import("@actspace/shared/runtime-v2").GrantLifetime[];
  /** A plugin edit submit carries what the user reviews; other approvals have none. */
  readonly review?: import("@actspace/shared/runtime-v2").PluginEditReview;
  /** The call runs on a connected server: the card shows `origin.tool` in the original tool's style plus the server name. */
  readonly origin?: import("@actspace/shared/host-protocol").HandOrigin;
};

/** 订阅模块的来源密钥库（`SettingsService.subscriptionSecrets()`）：Host 端口 `actspace.host.subscription` 的 `secrets`。 */
export interface DesktopSubscriptionSecrets {
  get(id: string): Promise<string | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
}

export type DesktopRuntimeApprovalDecision = {
  readonly requestId: string;
  readonly decision: "once" | "session" | "deny" | "timeout" | "abort";
  readonly suggestionId?: string;
  /** What the user wrote when denying (plugin edit); handed back to the Agent. */
  readonly reason?: string;
  readonly decidedAt: number;
};

export interface DesktopRuntimeApprovalPort {
  waitForDecision(request: DesktopRuntimeApprovalRequest): Promise<DesktopRuntimeApprovalDecision>;
  onApprovalRequired(request: DesktopRuntimeApprovalRequest): void;
  abortRequest?(requestId: string): void;
  abortAgentRun?(sessionId: string, agentRunId: string): number;
}

export interface DesktopRuntimeBrowserPort {
  readonly socketPath: string;
  getStatus(): Promise<{ readonly runState: string; readonly bridgeReady?: boolean }>;
  setRuntimeReady?(ready: boolean): void;
  isBrowserAllowed?(): boolean;
  setTurnTerminator?(terminate: (sessionId: string, turnId: string) => Promise<void>): void;
  setBrowserDisposer?(dispose: () => Promise<void>): void;
  setBootRecoveryMode?(enabled: boolean): void;
  endTurn?(sessionId: string, turnId: string): Promise<void>;
}
