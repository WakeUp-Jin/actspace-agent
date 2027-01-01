import type { DesktopBridge } from "@actspace/shared/desktop-bridge";
import { refuseNewSessionAgent, type SessionListPage, type SessionListPageInput } from "@actspace/shared";
import type { PluginEditReview, TaskReceipt, TaskSnapshot } from "@actspace/shared/runtime-v2";
import {
  mockEnglishLearningState,
  mockLocalUpdateState,
  mockUsableModels,
} from "./fixtures";
import {
  appendMockMessage,
  createMockSession,
  emptyTaskSnapshot,
  forkMockSession,
  openMockSideChat,
  listMockSessions,
  requireSession,
  sessionObservation,
  sessionProjection,
  type MockDb,
  type MockSession,
} from "./mock-db";
import { emitLiveMessage, type MockClock } from "./clock";
import { MOCK_REPLY, MOCK_SIDE_CHAT_REPLY, playReply, type ReplyPlayback } from "./stream-player";
import { MOCK_CONTEXT_PATHS, MOCK_CONTEXT_PATHS_REVISION, mockContextPanelView } from "./context-panel-fixture";
import { mockContextPathsPage } from "./context-paths-fixture";
import { createHandsMock, mockHostDescription } from "./hands-fixture";
import { createHostModelMock } from "./host-model-mock";
import { createModelConnectionsMock } from "./model-connections-fixture";
import { MOCK_HARNESS_STATS_SYNC, mockHarnessStats } from "./harness-stats-fixture";
import { createMockBundles, mockPluginList, mockPythonRuntimeStatus } from "./plugins-fixture";
import { createComputerUsePermissions } from "./computer-use-permissions";
import { mockUsageActivity } from "./usage-stats-fixture";
import { createSpaceMock } from "./space-handlers";
import { mockSpaceStoreOf } from "./space-store";
import { mockListMarkdownFiles, mockReadMarkdown, mockStatMarkdown, mockWriteMarkdown } from "./docs-fixture";

/** 按域覆盖 mock 实现；未覆盖的成员用默认实现，默认也没有的成员调用时 reject。 */
export type MockHandlers = { [D in keyof DesktopBridge]?: Partial<DesktopBridge[D]> };

const SYSTEM_PROMPT = "你是 ActSpace 的主 Agent。\n- 先理解需求，再动手修改。";

/** 分页视图建立在 `sessions.list` 之上：测试只覆盖 `sessions.list` 时，侧栏分页读到的是同一份数据。 */
async function listPage(clock: MockClock, input: SessionListPageInput): Promise<SessionListPage> {
  const items = (await clock.bridge.sessions.list({})).filter((item) => !item.isChildSession && !item.sideChatParentId &&
    (!input.search || (!item.hostId && item.title.toLowerCase().includes(input.search.toLowerCase()))) &&
    (input.hostId === undefined || item.hostId === input.hostId) &&
    (input.workspaceRoot === undefined || item.workspaceRoot === input.workspaceRoot) &&
    (input.pinned === undefined || Boolean(item.pinned) === input.pinned));
  const groups = new Map<string, SessionListPage["groups"][number]>();
  for (const item of items) {
    const group = { hostId: item.hostId, workspaceRoot: item.workspaceRoot ?? "", pinned: Boolean(item.pinned), hasMore: false };
    groups.set(JSON.stringify([group.hostId, group.workspaceRoot, group.pinned]), group);
  }
  return { items, groups: [...groups.values()], indexing: false, failed: 0 };
}

export function defaultHandlers(clock: MockClock): MockHandlers {
  const disabled = async () => ({ status: "unavailable", reason: "disabled" } as const);
  const { db } = clock;
  const playbacks = new Map<string, ReplyPlayback>();
  const bundles = createMockBundles();
  const taskSnapshot = (sessionId: string): TaskSnapshot => db.tasks.get(sessionId) ?? emptyTaskSnapshot(sessionId);
  const publishTasks = (snapshot: TaskSnapshot) => {
    db.tasks.set(snapshot.sessionId, { ...snapshot, revision: snapshot.revision + 1 });
    emitLiveMessage(clock, snapshot.sessionId, "task-queue-updated");
  };
  const touchSession = (sessionId: string, update: (session: ReturnType<typeof requireSession>) => void) => {
    update(requireSession(db, sessionId));
    emitLiveMessage(clock, sessionId, "session-title-updated");
  };

  return {
    ...createSpaceMock(clock),
    computerUse: {
      permissions: createComputerUsePermissions(new URLSearchParams("permissions=none")),
      resetSystemPermissions: async () => ({ reset: [], failed: [] }),
      resetApplications: async () => ({ ok: true }),
      applicationRequest: async () => null,
      decideApplication: async () => { throw new Error("No pending computer use request"); },
      getState: disabled, select: disabled, pause: disabled, resume: disabled, stop: disabled,
    },
    app: {
      getBootstrapState: async () => db.bootstrap, relaunch: async () => undefined,
      getLocalServiceNotice: async () => null, retryLocalService: async () => undefined,
    },
    resourceMonitor: { watch: async () => ({ history: [], latest: null }), copySnapshot: async () => "" },
    tasks: {
      command: async (command) => {
        if (command.op === "stop") playbacks.get(command.sessionId)?.abort();
        return { snapshot: taskSnapshot(command.sessionId) };
      },
      submit: async (input) => {
        const session = requireSession(db, input.sessionId);
        if (session.hostId && db.hosts.find((host) => host.hostId === session.hostId)?.state !== "connected") {
          return { status: "submission-failed", acknowledgement: "rejected", message: "远端 Host 未连接，草稿已保留。" };
        }
        const current = taskSnapshot(input.sessionId);
        const agentRunId = db.nextId("mock-run");
        const task: TaskReceipt["task"] = {
          taskId: input.submissionId, submissionId: input.submissionId, content: { kind: "composer-task", original: input.userInput, prepared: input.userInput },
          acceptedSeq: current.revision + 1, state: "claimed", targetRunId: null, runId: agentRunId, continuationOf: null,
        };
        publishTasks({ ...current, tasks: [...current.tasks, task] });
        appendMockMessage(db, session, "user", input.userInput, agentRunId);
        const playback = playReply(clock, { sessionId: input.sessionId, agentRunId, text: session.sideChat ? MOCK_SIDE_CHAT_REPLY : MOCK_REPLY });
        playbacks.set(input.sessionId, playback);
        return { task, revision: taskSnapshot(input.sessionId).revision, durableSeq: null };
      },
      abort: async ({ sessionId }) => {
        playbacks.get(sessionId)?.abort();
        return true;
      },
      listBackground: async () => [],
      readBackgroundOutput: async ({ taskId }) => { throw new Error(`Background task ${taskId} was not found.`); },
      stopBackground: async ({ taskId }) => { throw new Error(`Background task ${taskId} was not found.`); },
    },
    approvals: {
      listPending: async ({ sessionId } = {}) =>
        sessionId ? [...(db.pendingApprovals.get(sessionId) ?? [])] : [...db.pendingApprovals.values()].flat(),
      submit: async ({ requestId, decision }) => {
        for (const [sessionId, pending] of db.pendingApprovals) {
          const request = pending.find((item) => item.requestId === requestId);
          if (!request?.recovery) continue;
          db.pendingApprovals.set(sessionId, pending.filter((item) => item !== request));
          const { agentRunId, toolCallId } = request.recovery;
          clock.emit("agentStream", { type: "tool_approval_resolved", sessionId, agentRunId, toolCallId, requestId, decision });
          if (request.review) appendPluginEditResult(db, requireSession(db, sessionId), agentRunId, request.review, decision === "deny");
          const reply = request.review
            ? decision === "deny" ? "修改已被拒绝，worktree 保留。" : "插件修改已提交（mock 没有真的构建和加载）。"
            : decision === "deny" ? "已拒绝执行该命令。" : "命令已在 mock 中“执行”，没有真正运行。";
          const message = appendMockMessage(db, requireSession(db, sessionId), "assistant", reply, agentRunId);
          clock.emit("agentStream", { type: "agent_run_finished", sessionId, agentRunId, resultEventIds: [message.id] });
          // 远程成员的审批由对方保管：决定落地后回一份收据，写明实际生效的权限和版本。
          const receipt = mockSpaceStoreOf(clock).settleRemoteApproval(sessionId, requestId, decision);
          return receipt ? { ok: true, receipt } : { ok: true };
        }
        return { ok: false, reason: "审批请求不存在或已处理。" };
      },
    },
    dialogs: {
      selectFiles: async () => ({ canceled: true, attachments: [] }),
      selectImages: async () => ({ canceled: true, attachments: [] }),
      selectWorkspaceDirectory: async () => ({ canceled: false, workspaceRoot: "/Users/mock/code/picked-folder" }),
      importComposerImage: async () => ({ ok: false, error: { code: "write_failed", message: "浏览器 mock 模式不保存图片。" } }),
      getPathForFile: (file) => file.name,
    },
    workspaces: {
      list: async () => db.workspaces,
      setVisibility: async ({ workspaceId, hidden }) => {
        const workspace = db.workspaces.items.find((item) => item.id === workspaceId);
        if (!workspace) return { ok: false, error: "workspace_not_found" };
        db.workspaces = { ...db.workspaces, items: db.workspaces.items.map((item) => (item === workspace ? { ...item, hidden } : item)) };
        return { ok: true };
      },
      getEnvironment: async ({ workspaceRoot }) => ({
        workspaceRoot: workspaceRoot ?? db.bootstrap.workspaceRoot,
        workspaceLabel: "工作区",
        locationKind: "this_mac",
        git: { available: true, repository: false, detached: false, hasHead: false, branches: [], remotes: [] },
      }),
      getGitContext: async ({ workspaceRoot }) => ({ status: "not_repository", workspaceRoot: workspaceRoot ?? db.bootstrap.workspaceRoot, branches: [] }),
      createFolder: async ({ parentRoot, name }) => {
        const now = new Date().toISOString();
        const workspaceRoot = `${parentRoot.replace(/\/+$/, "")}/${name}`;
        const workspaceId = db.nextId("workspace");
        db.workspaces = { ...db.workspaces, items: [...db.workspaces.items, { id: workspaceId, kind: "folder", label: name, path: workspaceRoot, order: db.workspaces.items.length, createdAt: now, updatedAt: now }] };
        return { ok: true, workspaceId, workspaceRoot };
      },
      // 「文档」面板的数据来自内存里的示例目录（mock/docs-fixture.ts），预览、编辑、保存都能在浏览器里检查。
      listMarkdownFiles: async () => mockListMarkdownFiles(),
      readFile: async ({ relativePath }) => mockReadMarkdown(relativePath),
      statFile: async ({ relativePath }) => mockStatMarkdown(relativePath),
      writeMarkdownFile: async ({ relativePath, content }) => mockWriteMarkdown(relativePath, content),
      // 浏览器 mock 没有真实的关联应用；给几个示例应用，让交付卡的下拉菜单可以检查。
      listFileApplications: async () => ({
        applications: [
          { id: "/Applications/Microsoft Word.app", name: "Microsoft Word", default: true },
          { id: "/System/Applications/Pages.app", name: "Pages", default: false },
          { id: "/System/Applications/TextEdit.app", name: "TextEdit", default: false },
        ],
      }),
      listFileOpeners: async () => ({}),
      openFile: async () => ({ ok: true }),
      listOpenTools: async () => ({ tools: [] }),
      openInIde: async () => ({ ok: false, error: "open_failed" }),
      openInTool: async ({ workspaceRoot, toolId }) => ({ ok: false, workspaceRoot: workspaceRoot ?? db.bootstrap.workspaceRoot, toolId, error: "unsupported_platform" }),
    },
    sessions: {
      listPage: (input = {}) => listPage(clock, input),
      list: async ({ archived } = {}) => listMockSessions(db, archived ?? false),
      get: async ({ sessionId }) => {
        const session = db.sessions.get(sessionId);
        return session ? sessionProjection(session) : null;
      },
      getPage: async ({ sessionId }) => sessionProjection(requireSession(db, sessionId)),
      getProjectionSnapshot: async ({ sessionId }) => sessionProjection(requireSession(db, sessionId)),
      getObservation: async ({ sessionId }) => sessionObservation(requireSession(db, sessionId)),
      getPreview: async () => null,
      openAttachment: async () => ({ ok: true }),
      getSubagents: async () => [],
      liveOutput: async () => ({ runId: null, revision: 0, segments: [] }),
      getSubAgentTranscript: async () => [],
      create: async (input) => {
        // 和主进程同一条规则：Agent 要在名册里、而且是全局的。
        if (input?.agentId) {
          const found = await clock.bridge.agents.get(input.agentId);
          const refusal = await refuseNewSessionAgent({ get: async () => (found.ok ? found.value : null) }, input.agentId);
          if (refusal) throw new Error(refusal.message);
        }
        return sessionProjection(createMockSession(db, input));
      },
      fork: async ({ sessionId }) => sessionProjection(forkMockSession(db, sessionId)),
      openSideChat: async ({ parentSessionId }) => {
        const { session, inheritedTurnCount, runningTurnExcluded } = openMockSideChat(db, parentSessionId);
        return { session: sessionProjection(session), inheritedTurnCount, runningTurnExcluded };
      },
      listSideChats: async ({ parentSessionId }) => listMockSessions(db).filter((item) => item.sideChatParentId === parentSessionId).reverse(),
      pin: async ({ sessionId, pinned }) => { touchSession(sessionId, (session) => { session.pinned = pinned; }); return { ok: true }; },
      rename: async ({ sessionId, title }) => { touchSession(sessionId, (session) => { session.title = title; }); return { ok: true }; },
      setWorkspace: async ({ sessionId, workspaceRoot }) => { requireSession(db, sessionId).workspaceRoot = workspaceRoot; return { ok: true }; },
      setPermissionMode: async ({ sessionId, mode }) => {
        const session = db.sessions.get(sessionId);
        // 没有这条会话（比如旧测试里随手传的 id）和以前一样直接成功。
        if (session) mockSpaceStoreOf(clock).applySessionPermission(sessionId, mode);
        return { ok: true, mode };
      },
      setAgentMode: async ({ sessionId, mode }) => {
        const session = requireSession(db, sessionId);
        session.agentMode = mode;
        session.agentModeRevision += 1;
        return { ok: true, mode, revision: session.agentModeRevision };
      },
      archive: async ({ sessionId, archived }) => { touchSession(sessionId, (session) => { session.archived = archived; }); return { ok: true }; },
      archiveMany: async ({ sessionIds }) => {
        for (const sessionId of sessionIds) requireSession(db, sessionId).archived = true;
        return { ok: true, archivedSessionIds: sessionIds, failedSessionIds: [] };
      },
      setObserved: () => undefined,
      listContextPaths: async input => {
        if (input.revision !== MOCK_CONTEXT_PATHS_REVISION) throw new Error("Context revision stale; reload the panel.");
        return mockContextPathsPage(MOCK_CONTEXT_PATHS, input);
      },
      describeContextPanel: async ({ sessionId, release }) => release ? null : mockContextPanelView(sessionId, db.sessions.get(sessionId)),
    },
    usage: { getStatus: async () => null, cancel: async () => undefined, getActivity: async input => mockUsageActivity(input) },
    harnessStats: { query: async input => mockHarnessStats(input), getStatus: async () => MOCK_HARNESS_STATS_SYNC, cancel: async () => undefined },
    // 浏览器里没有 pty：列表为空，其余操作在 UI 上不会出现（终端入口只在开发功能开启时显示）。
    settings: {
      get: async () => db.settings,
      update: async (patch) => {
        db.settings = { ...db.settings, ...patch, agent: { ...db.settings.agent, ...patch.agent }, skills: { ...db.settings.skills, ...patch.skills } };
        return db.settings;
      },
      getV4: async () => db.settingsV4,
      updateV4: async ({ namespace, patch, expectedRevision }) => {
        const latest = db.settingsV4;
        if (expectedRevision !== latest.revision) return { ok: false, code: "revision_conflict", latest, message: "设置已在别处修改。" };
        const revision = `mock-${Number(latest.revision.replace("mock-", "")) + 1}`;
        db.settingsV4 = { ...latest, revision, settings: { ...latest.settings, [namespace]: { ...latest.settings[namespace], ...patch } } };
        if (namespace === "tools" && "plugins" in patch) {
          db.settingsV4.settings.tools.plugins = { ...latest.settings.tools.plugins, ...patch.plugins };
        }
        if (namespace === "tools" && "searchProviders" in patch) {
          db.settingsV4.settings.tools.searchProviders = { ...latest.settings.tools.searchProviders, ...patch.searchProviders };
        }
        clock.emit("settingsChanged", { revision, changedNamespaces: [namespace] });
        return { ok: true, snapshot: db.settingsV4 };
      },
      readSystemPrompt: async () => ({ path: db.settings.agent.systemPromptPath, content: SYSTEM_PROMPT }),
      getSearchUsage: async () => ({ ok: false }),
    },
    quickOpen: {
      consume: async () => null,
      getShortcutStatus: async () => ({ registered: false, accelerator: db.settings.shortcuts?.quickOpen.accelerator ?? "" }),
    },
    providers: {
      setKey: async ({ provider }) => {
        if (provider in db.settings.providers) db.settings.providers[provider as keyof typeof db.settings.providers] = { ...db.settings.providers[provider as keyof typeof db.settings.providers], hasApiKey: true };
        if (provider in db.settings.searchProviders) db.settings.searchProviders[provider as keyof typeof db.settings.searchProviders] = { hasApiKey: true };
        return { ok: true };
      },
      clearKey: async ({ provider }) => {
        if (provider in db.settings.providers) db.settings.providers[provider as keyof typeof db.settings.providers] = { ...db.settings.providers[provider as keyof typeof db.settings.providers], hasApiKey: false };
        if (provider in db.settings.searchProviders) db.settings.searchProviders[provider as keyof typeof db.settings.searchProviders] = { hasApiKey: false };
        return { ok: true };
      },
    },
    models: {
      listUsable: async () => ({ models: mockUsableModels() }),
    },
    modelConnections: createModelConnectionsMock(),
    englishLearning: { getState: async () => mockEnglishLearningState() },
    plugins: {
      list: async () => mockPluginList(db.settingsV4.settings),
      getBundles: async () => bundles.get(db.settingsV4.settings),
      setBundleEnabled: async (input) => bundles.setEnabled(input),
    },
    pythonRuntime: {
      getStatus: async () => mockPythonRuntimeStatus(),
      installExtension: async () => ({ ...mockPythonRuntimeStatus(), extension: { ...mockPythonRuntimeStatus().extension, state: "installing" as const, progress: { completed: 3, total: 22 } } }),
    },
    skills: { list: async () => ({ items: [], warnings: [] }) },
    updates: { getState: async () => mockLocalUpdateState() },
    appearance: {
      setUiZoom: () => undefined,
      setNativeTheme: () => undefined,
    },
    hosts: {
      ...createHandsMock(clock),
      ...createHostModelMock(clock),
      cancelPairing: async () => undefined,
      // 只回应 host.describe（运行位置菜单、设置页读角色和模型）；别的 Host 方法 mock 里没有数据。
      call: async ({ hostId, method }) => {
        if (method === "host.describe") return mockHostDescription(db, hostId);
        throw new Error(`Unsupported mock host method: ${method}`);
      },
      list: async () => db.hosts,
      activate: async () => undefined,
      reconnect: async (id) => {
        db.hosts = db.hosts.map((host) => (host.id === id && host.state === "offline" ? { ...host, state: "connected", error: undefined } : host));
        clock.emit("hostsChanged", db.hosts);
      },
      remove: async (id) => {
        db.hosts = db.hosts.filter((host) => host.id !== id);
        clock.emit("hostsChanged", db.hosts);
      },
    },
  };
}

/** 插件修改审批提交后，按真实结果文本的格式补一条 `plugin_edit_submit` 结果，让审批卡收成的那一行在 mock 里也能看到。 */
function appendPluginEditResult(db: MockDb, session: MockSession, runId: string, review: PluginEditReview, denied: boolean): void {
  const application = denied ? "rejected" : review.effective === "restart" ? "restart-required" : review.effective === "idle" ? "pending-idle" : "applied";
  const lines = [`修改名：${review.edit}`, `application: ${application}`, ...(denied ? [] : [`effective: ${review.effective}`]), `目的：${review.purpose}`, "改动：", ...review.summary.map((line) => `  ${line}`)];
  const message = appendMockMessage(db, session, "tool", "", runId);
  session.messages[session.messages.length - 1] = {
    ...message,
    tool: { name: "plugin_edit_submit", args: { name: review.edit }, result: { status: "completed", summary: `提交结果：${application}`, modelOutput: [{ type: "text", text: lines.join("\n") }] } },
  };
}
