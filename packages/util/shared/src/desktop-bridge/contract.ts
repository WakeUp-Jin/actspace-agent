import type * as S from "../index";
import type * as RV2 from "../runtime-v2/index";
import type { RuntimeSessionSnapshot } from "../runtime-v2/projection";
import type { SessionEventEnvelopeV1 } from "../runtime-v2/session-events";
import type { HostArtifactPreview, HostConnection, HostForwardedEnvelope, HostForwardMethod, HostForwardParams, HostForwardResult, HostRole, HostUploadProgress, HostPairingProgress } from "../host-protocol/index";
import { ENGLISH_LEARNING_CHANNELS } from "../english-learning";
import { HOST_IPC } from "../host-protocol/connections";
import { RESOURCE_MONITOR_CHANNELS } from "../resource-monitor";
import { RUNTIME_FIXED_RENDERER_CHANNELS as CH } from "../runtime-v2/fixed-renderer";
import { event, invoke, invokeWithDefault, local, send, type BridgeOf } from "./types";

/** `session:tool-detail` 的原始返回；renderer 自己投影成 MessageBlock。 */
export type DesktopToolDetailPage = {
  readonly snapshot: RuntimeSessionSnapshot;
  readonly journal: readonly SessionEventEnvelopeV1[];
};

export type EnginePathState = { custom: boolean; path?: string; reason?: string };
export type EnginePathSelection = { state: EnginePathState } | { error: string } | { canceled: true };

/** DOM `File` 的最小结构；shared 不依赖 DOM lib。 */
export interface DesktopFileHandle {
  readonly name: string;
  readonly size: number;
}

/** Desktop owns the local transport. A missing notice means no recovery UI is needed. */
export type LocalServiceNotice = "reconnecting" | "unavailable" | "waiting-for-exit" | null;

export type HostArtifactRef = { hostId: string; sessionId: string; artifactId: string };
export type HostCallInput<M extends HostForwardMethod = HostForwardMethod> = HostForwardParams<M>;
/** The renderer projects host.describe to a directory entry, including an empty default for a hand. */
export type DesktopHostDescription = {
  state: string;
  workspaces: { id: string; name: string; path: string }[];
  models: { id: string; name: string }[];
  defaultModel: string;
  role?: HostRole;
};
export type HostCallOutput<M extends HostForwardMethod = HostForwardMethod> =
  M extends "host.describe" ? DesktopHostDescription | HostForwardResult<M> : HostForwardResult<M>;
export type HostCallHandler<Context> = <P extends HostCallInput>(
  input: P, context: Context,
) => HostCallOutput<P["method"]> | Promise<HostCallOutput<P["method"]>>;
export type HostBridgeCall = <P extends HostCallInput>(input: P) => Promise<HostCallOutput<P["method"]>>;
export type HostEventEnvelope = HostForwardedEnvelope;

/**
 * 渲染进程能用的全部能力。channel 只取现有常量，不新造。
 * preload 按它生成 `window.actspace`，main 按它注册 handler，`check:ipc-channels` 以它为准。
 */
const members = {
  app: {
    getBootstrapState: invoke<void, S.BootstrapState>(CH.bootstrapState),
    /** V1 只供插件开关的重启按钮调用。重启服务后重连。应用更新自行在 Electron 重启应用。 */
    relaunch: invoke<void, void>(CH.relaunchApp),
    getLocalServiceNotice: invoke<void, LocalServiceNotice>(CH.getLocalServiceNotice),
    retryLocalService: invoke<void, void>(CH.retryLocalService),
  },
  resourceMonitor: {
    /** 设置「资源占用」页可见时 `true`、离开或页面隐藏时 `false`；返回采集器当前的曲线与最新读数。 */
    watch: invoke<boolean, S.ResourceWatchState>(RESOURCE_MONITOR_CHANNELS.watch),
    /** 生成纯文本快照（macOS 附 footprint，点击时才取）。 */
    copySnapshot: invoke<void, string>(RESOURCE_MONITOR_CHANNELS.copySnapshot),
    /** 以下两项只由悬浮窗发出，主窗口发来的会被忽略。 */
    setFloatLayout: send<S.ResourceFloatLayout>(RESOURCE_MONITOR_CHANNELS.setFloatLayout),
    closeFloat: send<void>(RESOURCE_MONITOR_CHANNELS.closeFloat),
  },
  tasks: {
    command: invoke<RV2.TaskCommand, RV2.TaskCommandResult>(CH.taskCommand),
    submit: invoke<RV2.SubmitTaskInput, RV2.TaskSubmissionResult>(CH.submitTask),
    abort: invoke<S.AbortAgentRunInput, boolean>(CH.abortAgentRun),
    listBackground: invoke<RV2.BackgroundTaskListInput, readonly RV2.BackgroundBashTaskView[]>(CH.listBackgroundTasks),
    readBackgroundOutput: invoke<RV2.BackgroundTaskInput, RV2.BackgroundTaskOutputView>(CH.readBackgroundTaskOutput),
    stopBackground: invoke<RV2.BackgroundTaskInput, RV2.BackgroundBashTaskView>(CH.stopBackgroundTask),
  },
  approvals: {
    submit: invoke<S.ApprovalDecideInput, S.ApprovalDecideResult>(CH.submitApproval),
    listPending: invokeWithDefault<S.ApprovalListPendingInput, S.PendingApprovalInfo[]>(CH.listPendingApprovals, {}),
  },
  dialogs: {
    selectFiles: invoke<{ remote?: boolean; documents?: boolean } | undefined, S.SelectFilesResult>(CH.selectFiles),
    selectImages: invoke<void, S.SelectImagesResult>(CH.selectImages),
    selectWorkspaceDirectory: invoke<S.SelectWorkspaceDirectoryInput | undefined, S.SelectWorkspaceDirectoryResult>(CH.selectWorkspaceDirectory),
    importComposerImage: invoke<S.ImportComposerImageInput, S.ImportComposerImageResult>(CH.importComposerImage),
    showArtifactContextMenu: invoke<S.ArtifactContextMenuInput, S.ArtifactContextMenuResult>(CH.showArtifactContextMenu),
    getPathForFile: local<(file: DesktopFileHandle) => string>(),
  },
  workspaces: {
    list: invoke<void, S.WorkspaceListResult>(CH.listWorkspaces),
    openInIde: invoke<S.WorkspaceIdInput, S.WorkspaceOpenInIdeResult>(CH.openWorkspaceInIde),
    setVisibility: invoke<S.WorkspaceVisibilityInput, S.WorkspaceVisibilityResult>(CH.setWorkspaceVisibility),
    getGitContext: invoke<S.WorkspaceGitContextInput, S.WorkspaceGitContext>(CH.getWorkspaceGitContext),
    createFolder: invoke<S.WorkspaceCreateFolderInput, S.WorkspaceCreateFolderResult>(CH.createWorkspaceFolder),
    listMarkdownFiles: invoke<S.WorkspaceListMarkdownFilesInput, S.WorkspaceListMarkdownFilesResult>(CH.listWorkspaceMarkdownFiles),
    readFile: invoke<S.WorkspaceReadFileInput, S.WorkspaceReadFileResult>(CH.readWorkspaceFile),
    statFile: invoke<S.WorkspaceStatFileInput, S.WorkspaceStatFileResult>(CH.statWorkspaceFile),
    writeMarkdownFile: invoke<S.WorkspaceWriteMarkdownFileInput, S.WorkspaceWriteMarkdownFileResult>(CH.writeWorkspaceMarkdownFile),
    listFileApplications: invoke<S.WorkspaceFileApplicationsInput, S.WorkspaceFileApplicationsResult>(CH.listWorkspaceFileApplications),
    openFile: invoke<S.WorkspaceOpenFileInput, S.WorkspaceOpenFileResult>(CH.openWorkspaceFile),
    getEnvironment: invoke<S.WorkspaceEnvironmentGetInput, S.WorkspaceEnvironmentSnapshot>(CH.getWorkspaceEnvironment),
    createBranch: invoke<S.WorkspaceGitCreateBranchInput, S.WorkspaceGitMutationResult>(CH.createWorkspaceBranch),
    switchBranch: invoke<S.WorkspaceGitSwitchBranchInput, S.WorkspaceGitMutationResult>(CH.switchWorkspaceBranch),
    commit: invoke<S.WorkspaceGitCommitInput, S.WorkspaceGitMutationResult>(CH.commitWorkspaceChanges),
    push: invoke<S.WorkspaceGitPushInput, S.WorkspaceGitMutationResult>(CH.pushWorkspaceBranch),
    commitAndPush: invoke<S.WorkspaceGitCommitAndPushInput, S.WorkspaceGitMutationResult>(CH.commitAndPushWorkspaceChanges),
    listOpenTools: invoke<void, S.WorkspaceOpenToolsResult>(CH.listWorkspaceOpenTools),
    openInTool: invoke<S.WorkspaceOpenInput, S.WorkspaceOpenResult>(CH.openWorkspaceInTool),
  },
  review: {
    getSnapshot: invoke<S.ReviewGetSnapshotInput, S.ReviewGetSnapshotResult>(CH.getReviewSnapshot),
    refreshSnapshot: invoke<S.ReviewGetSnapshotInput, S.ReviewGetSnapshotResult>(CH.refreshReviewSnapshot),
    getFileDiffs: invoke<S.ReviewGetFileDiffsInput, S.ReviewGetFileDiffsResult>(CH.getReviewFileDiffs),
    getFileContents: invoke<S.ReviewGetFileContentsInput, S.ReviewGetFileContentsResult>(CH.getReviewFileContents),
    listBranches: invoke<S.ReviewWorkspaceInput, S.ReviewListBranchesResult>(CH.listReviewBranches),
    listCommits: invoke<S.ReviewWorkspaceInput, S.ReviewListCommitsResult>(CH.listReviewCommits),
  },
  sessions: {
    listPage: invokeWithDefault<S.SessionListPageInput, S.SessionListPage>(CH.listSessionPage, {}),
    list: invokeWithDefault<S.SessionListInput, S.SessionListItem[]>(CH.listSessions, {}),
    /** 原始投影；`apps/desktop/src/renderer/api/sessions.ts` 负责 `projectChatWindow`。 */
    get: invoke<S.SessionGetInput, RV2.RuntimeDesktopSessionProjection | null>(CH.getSession),
    getPage: invoke<RV2.RuntimeSessionProjectionInput, RV2.RuntimeDesktopSessionProjection>(CH.getSessionPage),
    getProjectionSnapshot: invoke<RV2.RuntimeSessionProjectionInput, RV2.RuntimeDesktopSessionProjection>(CH.getSessionProjectionSnapshot),
    getObservation: invoke<RV2.RuntimeSessionProjectionInput, RV2.RuntimeSessionObservation>(CH.getSessionObservation),
    /** 原始页；`apps/desktop/src/renderer/api/sessions.ts` 负责投影成 MessageBlock。 */
    getToolDetail: invoke<{ sessionId: string; callId: string }, DesktopToolDetailPage>(CH.getSessionToolDetail),
    getPreview: invoke<S.SessionPreviewInput, S.SessionPreviewResult | null>(CH.getSessionPreview),
    /** 右侧子 Agent 面板的列表：每个子智能体一行（跨所有激活），由父 Journal 折叠。 */
    getSubagents: invoke<{ sessionId: string }, S.SubagentListItem[]>(CH.getSubagents),
    getSubAgentTranscript: invoke<S.SubAgentTranscriptGetInput, S.SessionEvent[]>(CH.getSubAgentTranscript),
    /**
     * 从观察快照的 output 取 runId 和基线 revision，按 sessions.output 分页取回正文与思考。
     * 未观察时先临时订阅，读完仅撤自己的订阅。快照没有正在输出的轮次时返回 null。
     */
    liveOutput: invoke<{ sessionId: string }, RV2.LiveOutputBaseline | null>(CH.getSessionLiveOutput),
    /** 子 Agent 面板的「停止」：后台的走后台任务的用户停止（模型下一步读到「用户停止了它」），同步的直接中断、等着的工具调用返回停止结果。 */
    interruptSubagent: invoke<{ sessionId: string; agentId: string }, { ok: boolean; message: string }>(CH.interruptSubagent),
    /** 外部子智能体详情的「在 Finder 中显示」：服务查父会话记录并校验路径。同机客户端负责显示，renderer 不传路径。 */
    revealSubagentRecord: invoke<{ sessionId: string; agentId: string }, { ok: boolean }>(CH.revealSubagentRecord),
    openAttachment: invoke<S.SessionAttachmentOpenInput, S.WorkspaceOpenFileResult>(CH.openSessionAttachment),
    /** 原始投影；`apps/desktop/src/renderer/api/sessions.ts` 负责 `projectChatWindow`。 */
    create: invokeWithDefault<S.SessionCreateInput, RV2.RuntimeDesktopSessionProjection>(CH.createSession, {}),
    /** 原始投影；`apps/desktop/src/renderer/api/sessions.ts` 负责 `projectChatWindow`。 */
    fork: invoke<S.SessionForkInput, RV2.RuntimeDesktopSessionProjection>(CH.forkSession),
    /** 侧边对话：分出与按主会话列出（含已收起的）。 */
    openSideChat: invoke<S.SideChatOpenInput, S.SideChatOpenResult>(CH.openSideChat),
    listSideChats: invoke<S.SideChatListInput, S.SessionListItem[]>(CH.listSideChats),
    pin: invoke<S.SessionPinInput, S.SessionPinResult>(CH.pinSession),
    rename: invoke<S.SessionRenameInput, S.SessionRenameResult>(CH.renameSession),
    setWorkspace: invoke<S.SessionWorkspaceInput, S.SessionWorkspaceResult>(CH.setSessionWorkspace),
    setPermissionMode: invoke<S.SessionPermissionModeInput, S.SessionPermissionModeResult>(CH.setSessionPermissionMode),
    setAgentMode: invoke<S.SessionAgentModeInput, S.SessionAgentModeResult>(CH.setSessionAgentMode),
    archive: invoke<S.SessionArchiveInput, S.SessionArchiveResult>(CH.archiveSession),
    archiveMany: invoke<S.SessionArchiveManyInput, S.SessionArchiveManyResult>(CH.archiveSessions),
    /**
     * 渲染进程当前选中/订阅的会话 id 全集（每次变化整体替换）。主进程按差集订阅和撤订。
     * 服务决定何时释放空闲会话。
     */
    setObserved: send<readonly string[]>(CH.setObservedSessions),
    /** 当前 Context 与异步历史摘要，支持条件读取和有界明细。 */
    describeContextPanel: invoke<S.DescribeContextPanelInput, S.ContextPanelResponse | null>(CH.describeContextPanel),
    listContextPaths: invoke<S.ContextPathsInput, S.ContextPathsPage>(CH.listContextPaths),
    listContextEntries: invoke<S.ContextEntriesInput, S.ContextEntriesPage>(CH.listContextEntries),
    readContextEntry: invoke<S.ContextEntryInput, S.ContextEntryText>(CH.readContextEntry),
    readArtifact: invoke<S.SessionArtifactReadInput, S.SessionArtifactReadResult>(CH.readSessionArtifact),
  },
  usage: {
    getStatus: invoke<{ requestId: string }, S.UsageQueryProgress | null>(CH.getUsageQueryStatus),
    cancel: invoke<{ requestId: string }, void>(CH.cancelUsageQuery),
    getActivity: invoke<S.UsageStatisticsGetInput, S.UsageActivitySnapshot | null>(CH.getUsageActivity),
  },
  /** 设置 →「Harness 统计」：按 tab 按需查询；同步在后台进行，进度见 getStatus。 */
  harnessStats: {
    query: invoke<S.HarnessStatsQueryInput, S.HarnessStatsQueryResult | null>(CH.queryHarnessStats),
    getStatus: invoke<void, S.HarnessStatsSyncStatus | null>(CH.getHarnessStatsStatus),
    cancel: invoke<{ requestId: string }, void>(CH.cancelHarnessStats),
  },
  /** 左侧「Harness 自进化」页：每个方法对应 `harness.evolution` 服务的一个方法（V2-03 第 4 节）；Host 没起来时都 reject。 */
  harnessEvolution: {
    /** 可带 `{ agentId }`：待审核数和处理中数只数这个 Agent（名册详情、自进化页的 Agent 筛选用）；不带就是全部。 */
    overview: invokeWithDefault<S.EvolutionAgentFilter, S.EvolutionOverview>(CH.getEvolutionOverview, {}),
    listEdits: invokeWithDefault<S.EvolutionAgentFilter, S.EvolutionEditSummary[]>(CH.listEvolutionEdits, {}),
    /** 参数是修改的名字（`EvolutionEditSummary.id`）；没有这个修改时是 `null`。 */
    getEdit: invoke<string, S.EvolutionEditDetail | null>(CH.getEvolutionEdit),
    decide: invoke<S.EvolutionDecideInput, S.EvolutionApplyResult>(CH.decideEvolutionEdit),
    retry: invoke<string, S.EvolutionApplyResult>(CH.retryEvolutionEdit),
    history: invokeWithDefault<S.EvolutionAgentFilter, S.EvolutionHistoryEntry[]>(CH.getEvolutionHistory, {}),
    runNow: invoke<void, S.EvolutionRunNowResult>(CH.runEvolutionNow),
    stop: invoke<void, void>(CH.stopEvolutionRun),
    /** 上次（或当前）运行的会话；从没运行过是 `null`。 */
    lastRunSession: invoke<void, S.EvolutionRunSession | null>(CH.getEvolutionRunSession),
    getSettings: invoke<void, S.HarnessEvolutionSettings>(CH.getEvolutionSettings),
    setSettings: invoke<S.HarnessEvolutionSettingsPatch, S.HarnessEvolutionSettings>(CH.setEvolutionSettings),
    checkEnvironment: invoke<void, S.EvaluationEnvironmentStatus>(CH.checkEvolutionEnvironment),
    installHarbor: invoke<S.EvaluationHarborInstallInput, S.EvaluationHarborInstallResult>(CH.installEvolutionHarbor),
    connectEvaluationProvider: invoke<S.EvaluationProviderConnectInput, S.EvaluationProviderResult>(CH.connectEvolutionEvaluationProvider),
    disconnectEvaluationProvider: invoke<{ provider: S.EvaluationCloudProvider }, S.EvaluationProviderResult>(CH.disconnectEvolutionEvaluationProvider),
  },
  /**
   * 名册（Space V1）：全局 Agent 的增删改查。每个 invoke 返回 `SpaceCallResult`（服务报错时 `{ ok: false, code, message }`，不抛）；
   * 渲染层用 `api/agents` 拆开，不直接读这里。
   */
  agents: {
    list: invokeWithDefault<S.AgentsListInput, S.SpaceCallResult<S.AgentRecord[]>>(CH.listAgents, {}),
    get: invoke<string, S.SpaceCallResult<S.AgentRecord | null>>(CH.getAgent),
    /** 详情：身份、配置摘要、在哪些 Space、最近的记录。 */
    detail: invoke<string, S.SpaceCallResult<S.AgentDetail | null>>(CH.getAgentDetail),
    create: invoke<S.AgentCreateRequest, S.SpaceCallResult<S.AgentRecord>>(CH.createAgent),
    update: invoke<S.AgentUpdateRequest, S.SpaceCallResult<S.AgentRecord>>(CH.updateAgent),
    /** 「留下」：局部 Agent 变全局。 */
    promote: invoke<S.AgentPromoteRequest, S.SpaceCallResult<S.AgentRecord>>(CH.promoteAgent),
    previewDelete: invoke<string, S.SpaceCallResult<S.AgentDeletePreview>>(CH.previewDeleteAgent),
    delete: invoke<string, S.SpaceCallResult<void>>(CH.deleteAgent),
    /** `true` 开始推名册变化（`events.agentsChanged`），返回全局 Agent 现状；`false` 停。可重复调用：重复开不会多订阅，只是再给一次现状。 */
    watch: invoke<boolean, S.SpaceCallResult<S.AgentRecord[]>>(CH.watchAgents),
  },
  /** Space（Space V1）：列表、详情、成员、归档删除、消息流水、库、看板、实时推送。返回 `SpaceCallResult`，见 `agents`。 */
  engines: {
    getPath: invoke<S.AgentEngine, EnginePathState>(CH.getEnginePath),
    selectPath: invoke<S.AgentEngine, EnginePathSelection>(CH.selectEnginePath),
    resetPath: invoke<S.AgentEngine, EnginePathState>(CH.resetEnginePath),
    detect: invoke<{ engine: S.AgentEngine }, { available: boolean; reason?: string }>(CH.detectEngine),
    models: invoke<{ engine: S.AgentEngine }, { id: string; label: string; efforts: readonly string[]; defaultEffort?: string }[]>(CH.listEngineModels),
  },
  spaces: {
    list: invoke<void, S.SpaceCallResult<S.SpaceSummary[]>>(CH.listSpaces),
    get: invoke<string, S.SpaceCallResult<S.SpaceDetail | null>>(CH.getSpace),
    create: invoke<S.SpaceCreateInput, S.SpaceCallResult<S.SpaceDetail>>(CH.createSpace),
    update: invoke<S.SpaceUpdateRequest, S.SpaceCallResult<S.SpaceRecord>>(CH.updateSpace),
    addMember: invoke<S.SpaceMemberAddRequest, S.SpaceCallResult<S.AddMemberResult>>(CH.addSpaceMember),
    setServerMode: invoke<S.SpaceServerModeRequest, S.SpaceCallResult<void>>(CH.setSpaceServerMode),
    sendMember: invoke<S.SpaceSendMemberRequest, S.SpaceCallResult<S.SpaceSendMemberReceipt>>(CH.sendSpaceMember),
    stopMember: invoke<S.SpaceStopMemberRequest, S.SpaceCallResult<S.SpaceStopMemberReceipt>>(CH.stopSpaceMember),
    setMemberPermission: invoke<S.SpaceSetMemberPermissionRequest, S.SpaceCallResult<S.SpaceMemberPermissionReceipt>>(CH.setSpaceMemberPermission),
    removeMember: invoke<S.SpaceMemberRemoveRequest, S.SpaceCallResult<void>>(CH.removeSpaceMember),
    previewArchive: invoke<string, S.SpaceCallResult<S.SpaceArchivePreview>>(CH.previewArchiveSpace),
    archive: invoke<string, S.SpaceCallResult<S.SpaceRecord>>(CH.archiveSpace),
    restore: invoke<string, S.SpaceCallResult<S.SpaceRecord>>(CH.restoreSpace),
    previewDelete: invoke<string, S.SpaceCallResult<S.SpaceDeletePreview>>(CH.previewDeleteSpace),
    delete: invoke<string, S.SpaceCallResult<void>>(CH.deleteSpace),
    /** 消息流水，最新的在前翻；`before` 是上一页的 `nextBefore`。 */
    messages: invoke<S.SpaceMessagesRequest, S.SpaceCallResult<S.SpaceMessagePage>>(CH.listSpaceMessages),
    /** 库 = 交付过的文件清单（`present`），按绝对路径合并，最近的在前，带「文件还在不在」。 */
    library: invoke<string, S.SpaceCallResult<S.SpaceLibraryEntry[]>>(CH.listSpaceLibrary),
    /** 整个 Space 的统计（右栏「统计」标签）：统计库的用量、轮次、时长，加消息记录条数和看板的数。只读索引和内存，不读会话日志。 */
    stats: invoke<string, S.SpaceCallResult<S.SpaceStats>>(CH.getSpaceStats),
    /** 在 Finder 里显示库里的一个文件；主进程只接受这个 Space 交付记录里有的路径。 */
    revealLibraryFile: invoke<S.SpaceLibraryFileRequest, S.SpaceCallResult<void>>(CH.revealSpaceLibraryFile),
    markViewed: invoke<S.SpaceMarkViewedRequest, S.SpaceCallResult<void>>(CH.markSpaceViewed),
    /** 对「留下」卡片点「不用」。「留下」本身是 `agents.promote`。 */
    dismissKeep: invoke<S.SpaceKeepDismissRequest, S.SpaceCallResult<void>>(CH.dismissSpaceKeep),
    board: invoke<string, S.SpaceCallResult<S.BoardSnapshot>>(CH.getSpaceBoard),
    /** `true` 开始推 Space 列表变化（`events.spacesChanged`），返回现状；`false` 停。可重复调用。 */
    watchList: invoke<boolean, S.SpaceCallResult<S.SpaceSummary[]>>(CH.watchSpaces),
    /** 开始推一个 Space 的变化（`events.spaceChanged`，带 `spaceId`），返回它的现状；没有这个 Space 返回 `null` 且不订阅。可重复调用。 */
    observe: invoke<string, S.SpaceCallResult<S.SpaceDetail | null>>(CH.observeSpace),
    unobserve: invoke<string, S.SpaceCallResult<void>>(CH.unobserveSpace),
  },
  /**
   * 订阅和渠道（Space V1、V1-07）。密钥只进不出：界面提交的明文进来，读回只有「已设置」；
   * 系统生成的密钥只在 create / update / decideProposal(approve) 那次返回的 `generatedSecret` 里带一次。
   */
  subscriptions: {
    list: invoke<string, S.SpaceCallResult<S.SubscriptionView[]>>(CH.listSubscriptions),
    create: invoke<S.SubscriptionCreateRequest, S.SpaceCallResult<S.SubscriptionSaved>>(CH.createSubscription),
    update: invoke<S.SubscriptionUpdateRequest, S.SpaceCallResult<S.SubscriptionSaved>>(CH.updateSubscription),
    delete: invoke<S.SubscriptionDeleteRequest, S.SpaceCallResult<void>>(CH.deleteSubscription),
    test: invoke<S.SubscriptionTestRequest, S.SpaceCallResult<S.SourceTestResult>>(CH.testSubscriptionSource),
    sources: invoke<void, S.SpaceCallResult<S.SourceDefinition[]>>(CH.listSubscriptionSources),
    listChannels: invoke<void, S.SpaceCallResult<S.ChannelView[]>>(CH.listChannels),
    saveChannel: invoke<S.ChannelSaveRequest, S.SpaceCallResult<S.ChannelView>>(CH.saveChannel),
    deleteChannel: invoke<string, S.SpaceCallResult<void>>(CH.deleteChannel),
    /** 「按群指定」的可选项（飞书：机器人所在的群）。 */
    routeTargets: invoke<S.ChannelRouteTargetsRequest, S.SpaceCallResult<S.RouteTarget[]>>(CH.listChannelRouteTargets),
    listProposals: invoke<string, S.SpaceCallResult<S.SubscriptionProposal[]>>(CH.listSubscriptionProposals),
    decideProposal: invoke<S.SubscriptionProposalDecideRequest, S.SpaceCallResult<S.SubscriptionSaved | null>>(CH.decideSubscriptionProposal),
    /** 重发失败的对外回复（只有失败的才行，已发出的拒绝并写明原因）。 */
    retryReply: invoke<S.ReplyRetryRequest, S.SpaceCallResult<S.ReplyExternalResult>>(CH.retrySubscriptionReply),
  },
  settings: {
    get: invoke<void, S.AppSettings>(CH.getSettings),
    update: invoke<S.SettingsUpdateInput, S.AppSettings>(CH.updateSettings),
    getV4: invoke<void, S.SettingsV4Snapshot>(CH.getSettingsV4),
    updateV4: invoke<S.SettingsV4UpdateInput, S.SettingsV4UpdateResult>(CH.updateSettingsV4),
    readSystemPrompt: invoke<void, S.AgentSystemPromptFile>(CH.readAgentSystemPrompt),
    writeSystemPrompt: invoke<S.WriteAgentSystemPromptInput, S.AgentSystemPromptFile>(CH.writeAgentSystemPrompt),
    updateImageGeneration: invoke<S.UpdateImageGenerationSettingsInput, S.UpdateImageGenerationSettingsResult>(CH.updateImageGeneration),
    getSearchUsage: invoke<void, S.SearchUsageResult>(CH.getSearchUsage),
  },
  quickOpen: {
    consume: invoke<void, S.QuickOpenRequest | null>(CH.quickOpenConsume),
    getShortcutStatus: invoke<void, S.QuickOpenShortcutStatus>(CH.quickOpenStatus),
    updateShortcut: invoke<S.QuickOpenShortcutUpdateInput, S.QuickOpenShortcutUpdateResult>(CH.quickOpenUpdate),
  },
  providers: {
    setKey: invoke<S.SetProviderKeyInput, S.SetProviderKeyResult>(CH.setProviderKey),
    clearKey: invoke<S.ClearProviderKeyInput, S.ClearProviderKeyResult>(CH.clearProviderKey),
  },
  models: {
    listUsable: invoke<S.ModelsListUsableInput, S.ModelsListUsableResult>(CH.listUsableModels),
  },
  /** 设置 › 模型：连接、连接下的模型、用途表。每个修改都返回整份视图。 */
  modelConnections: {
    list: invoke<void, S.ModelConnectionsView>(CH.listModelConnections),
    probe: invoke<S.ConnectionProbeInput, S.ConnectionProbeResult>(CH.probeModelConnection),
    create: invoke<S.ConnectionCreateInput, S.ModelConnectionsResult>(CH.createModelConnection),
    update: invoke<S.ConnectionUpdateInput, S.ModelConnectionsResult>(CH.updateModelConnection),
    remove: invoke<S.ConnectionIdInput, S.ModelConnectionsResult>(CH.removeModelConnection),
    addModels: invoke<S.ConnectionModelsAddInput, S.ModelConnectionsResult>(CH.addConnectionModels),
    updateModel: invoke<S.ConnectionModelPatch, S.ModelConnectionsResult>(CH.updateConnectionModel),
    removeModel: invoke<S.ModelKeyInput, S.ModelConnectionsResult>(CH.removeConnectionModel),
    preview: invoke<S.ModelPreviewInput, S.ModelPreviewResult>(CH.previewConnectionModel),
    updatePurposes: invoke<S.PurposesUpdateInput, S.ModelConnectionsResult>(CH.updateModelPurposes),
    getBalance: invoke<S.ConnectionIdInput, S.ProviderBalanceSnapshot>(CH.getConnectionBalance),
  },
  englishLearning: {
    getState: invoke<void, S.EnglishLearningState>(ENGLISH_LEARNING_CHANNELS.getState),
    setTarget: invoke<S.EnglishLearningTargetInput, S.EnglishLearningState>(ENGLISH_LEARNING_CHANNELS.setTarget),
    stopSpeech: invoke<void, S.EnglishLearningState>(ENGLISH_LEARNING_CHANNELS.stop),
    previewSpeech: invoke<void, S.EnglishLearningState>(ENGLISH_LEARNING_CHANNELS.preview),
  },
  browserBridge: {
    getStatus: invoke<void, S.BrowserBridgeStatus>(CH.getBrowserBridgeStatus),
    connect: invoke<void, S.BrowserBridgeInstallResult>(CH.connectBrowserBridge),
    /** main 弹系统目录对话框并校验；renderer 不传路径。 */
    selectSourceExtension: invoke<void, S.BrowserBridgeActionResult>(CH.selectBrowserSourceExtension),
    switchToBundledExtension: invoke<void, S.BrowserBridgeActionResult>(CH.useBundledBrowserExtension),
    prepareUpdate: invoke<void, S.BrowserBridgeInstallResult>(CH.prepareBrowserBridgeUpdate),
    disconnect: invoke<void, S.BrowserBridgeActionResult>(CH.disconnectBrowserBridge),
    selectInstance: invoke<string, S.BrowserBridgeActionResult>(CH.selectBrowserBridgeInstance),
    openExtensions: invoke<void, S.BrowserBridgeActionResult>(CH.openBrowserExtensions),
    revealExtensionDirectory: invoke<void, S.BrowserBridgeActionResult>(CH.revealBrowserExtensionDirectory),
    /** 只编译 main 已保存并校验过的源码目录。 */
    installFromRepo: invoke<void, S.BrowserBridgeInstallResult>(CH.installBrowserBridgeFromRepo),
    installNativeHost: invoke<void, S.BrowserBridgeActionResult>(CH.installBrowserBridgeNativeHost),
  },
  computerUse: {
    permissions: invoke<S.ComputerUsePermissionsInput, S.ComputerUseSystemPermissions>(CH.computerUsePermissions),
    resetApplications: invoke<S.ComputerUseResetApplicationsInput, { ok: true }>(CH.computerUseResetApplications),
    applicationRequest: invoke<S.ComputerUseApplicationRequestInput, S.ComputerUseApplicationRequest | null>(CH.computerUseApplicationRequest),
    decideApplication: invoke<S.ComputerUseDecideApplicationInput, { ok: true }>(CH.computerUseDecideApplication),
    getState: invoke<S.ComputerUseSessionInput, S.ComputerUseState>(CH.computerUseGetState),
    select: invoke<S.ComputerUseSelectInput, S.ComputerUseState>(CH.computerUseSelect),
    pause: invoke<S.ComputerUseSessionInput, S.ComputerUseState>(CH.computerUsePause),
    resume: invoke<S.ComputerUseSessionInput, S.ComputerUseState>(CH.computerUseResume),
    stop: invoke<S.ComputerUseSessionInput, S.ComputerUseState>(CH.computerUseStop),
  },
  plugins: {
    list: invoke<void, S.PluginListItem[]>(CH.listPlugins),
    /** 自写插件包一组：业务插件启动失败时由最小组合提供。 */
    getBundles: invoke<void, S.PluginBundlesState>(CH.getPluginBundles),
    /** 启用或停用一个自写插件包；Host 检查、构建、应用，不再弹审批。 */
    setBundleEnabled: invoke<S.PluginSetBundleEnabledInput, S.PluginSetBundleEnabledResult>(CH.setPluginBundleEnabled),
  },
  pythonRuntime: {
    getStatus: invoke<void, S.PythonRuntimeStatus>(CH.getPythonRuntimeStatus),
    /** Starts the extension download when it is not installed or installing; resolves with the status right after. */
    installExtension: invoke<void, S.PythonRuntimeStatus>(CH.installPythonExtension),
  },
  skills: {
    list: invokeWithDefault<S.SkillListInput, S.SkillListResult>(CH.listSkills, {}),
    install: invoke<void, S.SkillInstallResult>(CH.installSkill),
    uninstall: invoke<S.SkillUninstallInput, S.SkillUninstallResult>(CH.uninstallSkill),
  },
  updates: {
    getState: invoke<void, S.LocalUpdateState>(CH.getLocalUpdateState),
    selectSource: invoke<void, S.LocalUpdateSelectSourceResult>(CH.selectLocalUpdateSource),
    start: invoke<void, S.LocalUpdateStartResult>(CH.startLocalUpdate),
  },
  appearance: {
    /** 整窗缩放：preload 直接调 webFrame，无需 IPC 往返。 */
    setUiZoom: local<(factor: number) => void>(),
    /** 主题三态同步原生 chrome（main 设 nativeTheme.themeSource，并记下来给下次启动的第一帧用）。 */
    setNativeTheme: send<"light" | "dark" | "system">(CH.setNativeTheme),
  },
  hosts: {
    list: invoke<void, HostConnection[]>(HOST_IPC.list),
    cancelPairing: invoke<{ requestId: string }, void>(HOST_IPC.cancelPairing),
    remove: invoke<string, void>(HOST_IPC.remove),
    reconnect: invoke<string, void>(HOST_IPC.reconnect),
    activate: invoke<string | null, void>(HOST_IPC.activate),
    preview: invoke<HostArtifactRef, HostArtifactPreview>(HOST_IPC.preview),
    download: invoke<HostArtifactRef, void>(HOST_IPC.download),
    /** 每个连接一项：手或 Agent、给本机会话使用的开关、代理工具清单。 */
    handList: invoke<void, S.RemoteHandView[]>(CH.listHostHands),
    setHandEnabled: invoke<S.RemoteHandSetEnabledInput, void>(CH.setHostHandEnabled),
    /** 粘贴连接码添加服务器；名称取服务器的主机名。 */
    addByCode: invoke<S.AddHostByCodeInput, HostConnection>(CH.addHostByCode),
    sshHosts: invoke<void, readonly S.SshHostEntry[]>(CH.sshHosts),
    /** 「用本机的」列表：本机各连接能不能复制到服务器、不能的原因；不带 Key。 */
    modelSources: invoke<void, S.HostModelSourceView[]>(HOST_IPC.modelSources),
    /** 给服务器配置、更换或移除模型（`source: null`）；进度走 `events.hostModelProgress`，返回最后一次进度。 */
    setModel: invoke<S.HostSetModelRequest, S.HostModelProgress>(HOST_IPC.setModel),
  },
  events: {
    agentStream: event<S.RuntimeStreamEvent>(CH.agentStream),
    sessionLive: event<RV2.RuntimeDesktopLiveEnvelope>(CH.sessionLiveEvent),
    reviewChanged: event<S.ReviewChangeNotification>(CH.reviewChanged),
    /** 自进化的状态变了：运行开始和结束、修改的状态变化、设置变化。页面收到后重新拉数据。 */
    harnessEvolutionChanged: event<S.HarnessEvolutionChange>(CH.harnessEvolutionChanged),
    /** 名册变化，或要求重读（Host 重启后）；先 `agents.watch(true)`。 */
    agentsChanged: event<S.AgentsPush>(CH.agentsChanged),
    /** Space 列表变化，或要求重读；先 `spaces.watchList(true)`。 */
    spacesChanged: event<S.SpaceListPush>(CH.spacesChanged),
    /** 一个被观察的 Space 的变化，或要求重读；先 `spaces.observe(id)`。 */
    spaceChanged: event<S.SpacePush>(CH.spaceChanged),
    settingsChanged: event<S.SettingsV4ChangedNotification>(CH.settingsChangedV4),
    quickOpenRequested: event<void>(CH.quickOpenRequested),
    localServiceNoticeChanged: event<LocalServiceNotice>(CH.localServiceNoticeChanged),
    englishLearningStateChanged: event<S.EnglishLearningState>(ENGLISH_LEARNING_CHANNELS.stateChanged),
    /** 主进程开始优雅退出；main 不带 payload 时按正常退出处理。 */
    shuttingDown: event<S.AppShutdownNotice>(CH.appShuttingDown, { reason: "normal" }),
    hostsChanged: event<HostConnection[]>(HOST_IPC.changed),
    hostPairingProgress: event<HostPairingProgress>(HOST_IPC.pairingProgress),
    hostModelProgress: event<S.HostModelProgress>(HOST_IPC.modelProgress),
    hostHandsChanged: event<S.RemoteHandView[]>(CH.hostHandsChanged),
    hostEvent: event<HostEventEnvelope>(HOST_IPC.event),
    hostUploadProgress: event<HostUploadProgress>(HOST_IPC.uploadProgress),
    resourceSample: event<S.ResourceSampleNotice>(RESOURCE_MONITOR_CHANNELS.sample),
    /** 只发给悬浮窗：加载完成时的完整状态。 */
    resourceFloatState: event<S.ResourceFloatState>(RESOURCE_MONITOR_CHANNELS.floatState),
  },
} as const;

/** Bind same-name method signatures before adding the proxy that returns their union. */
export type DirectBridgeMembers = typeof members;
export const desktopBridgeContract = {
  ...members,
  hosts: {
    ...members.hosts,
    call: invoke<HostCallInput, HostCallOutput, HostBridgeCall>(HOST_IPC.call),
  },
} as const;
export type DesktopBridgeContract = typeof desktopBridgeContract;
/** The generated preload and main-process handlers keep the target-dependent call signature. */
export type DesktopPreloadBridge = BridgeOf<DesktopBridgeContract>;
/** The existing renderer also installs partial mocks that answer only host.describe. */
export type DesktopBridge = Omit<DesktopPreloadBridge, "hosts"> & {
  readonly hosts: Omit<DesktopPreloadBridge["hosts"], "call"> & {
    readonly call: (input: HostCallInput) => Promise<HostCallOutput>;
  };
};
