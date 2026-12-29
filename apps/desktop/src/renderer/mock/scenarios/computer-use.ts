/** 系统权限、应用审批、手动选窗、后台暂停、前台交接和截图回看。只用内存与示意图，绝不读桌面或投递输入。 */
import { COMPUTER_USE_RENDERER_ID, type ComputerUseApplicationRequest, type ComputerUseState, type ComputerUseToolPreview } from "@actspace/shared";
import type { TaskRecord } from "@actspace/shared/runtime-v2";
import type { MockClock } from "../clock";
import { createComputerUsePermissions } from "../computer-use-permissions";
import { mockUsableModels } from "../fixtures";
import type { MockHandlers } from "../handlers";
import { appendMockMessage, emptyTaskSnapshot, requireSession } from "../mock-db";
import { mockPluginList } from "../plugins-fixture";
import { lastRunId, seedSession } from "./seed";

const title = "Notes — 窗口 A · 项目排期与评审 · 周三下午的设计走查 · 很长的窗口标题不会挤掉停止按钮";
const frame = { frameId: "F1", artifactId: "mock-computer-image", capturedAt: "2026-10-06T08:58:00Z", width: 600, height: 320, historical: false };

function sampleImage() {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const tokens = getComputedStyle(document.documentElement);
  ctx.fillStyle = tokens.getPropertyValue("--act-color-surface");
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = tokens.getPropertyValue("--act-color-text");
  ctx.font = "24px system-ui";
  ctx.fillText("窗口 A    /    设计走查", 36, 60);
  ctx.font = "48px system-ui";
  ctx.fillText("周三   14:00", 36, 184);
  return canvas.toDataURL("image/png");
}

export function computerUseScenario(clock: MockClock): MockHandlers {
  const { db } = clock;
  const params = new URLSearchParams(window.location.search);
  const permissions = createComputerUsePermissions(params);
  const approval = params.get("approval");
  let loaded = params.get("plugin") !== "off";
  const picker = params.get("picker");
  db.settingsV4.settings.tools.plugins = { ...db.settingsV4.settings.tools.plugins, "computer-use": loaded };
  if (params.get("cursor") === "off") db.settingsV4.settings.tools.computerUseVisualCursor = false;
  const session = seedSession(db, { title: "窗口 A · 设计走查", minutesAgo: 1, turns: [["确认走查时间，再看看最初的截图。", null]] });
  const run = lastRunId(session);
  const rows: ComputerUseToolPreview[] = [
    { action: "screenshot", delivery: "not_sent", frame },
    { action: "click", delivery: "not_sent", code: "feedback_unavailable" },
    { action: "click", delivery: "sent", frame: { ...frame, frameId: "F2", artifactId: "removed" } },
    { action: "type", delivery: "not_sent", code: "target_in_use" },
    { action: "key", delivery: "unknown", code: "input_failed" },
    { action: "recall_frame", delivery: "not_sent", frame: { ...frame, historical: true } },
  ];
  for (const props of rows) {
    session.messages.push({
      id: db.nextId("tool"), role: "tool", content: "", createdAt: session.updatedAt, agentRunId: run,
      tool: {
        name: "computer_use", args: { action: props.action },
        result: {
          status: props.code ? "failed" : "completed", summary: "操控电脑",
          renderer: { id: COMPUTER_USE_RENDERER_ID, schemaVersion: 1, props },
        },
      },
    });
  }
  session.messages.push({ id: db.nextId("assistant"), role: "assistant", content: "最初的截图显示设计走查定在周三 14:00。", createdAt: session.updatedAt, agentRunId: run });

  let owner: string | null = null;
  let state: ComputerUseState = { status: "idle" };
  let selectedAtRevision = 0;
  let pauseOnObservation: "target_in_use" | "background_unavailable" | undefined;
  const current = (id: string): ComputerUseState => !loaded ? { status: "unavailable", reason: "disabled" }
    : owner && owner !== id ? { status: "busy", reason: "busy" } : state;
  const clear = () => {
    owner = null;
    state = { status: "idle" };
    return state;
  };

  // Only the approval fixtures replace the mock reply. The default scene still exercises the manual picker.
  const granted = new Set<string>();
  const ready = () => loaded && db.settingsV4.settings.tools.plugins?.["computer-use"] === true;
  type Call = { sessionId: string; agentRunId: string; toolCallId: string; requestId: string; details: ComputerUseApplicationRequest };
  let call: Call | undefined;
  function bind({ sessionId, details }: Call) {
    owner = sessionId;
    state = { status: "active", mode: "background", title: details.name };
  }
  function finish(reason: "deny" | "stop" | "abort") {
    clear();
    if (!call) return;
    const { sessionId, agentRunId } = call;
    call = undefined;
    db.pendingApprovals.delete(sessionId);
    db.tasks.set(sessionId, { ...emptyTaskSnapshot(sessionId), revision: (db.tasks.get(sessionId)?.revision ?? 0) + 1 });
    if (reason === "abort") {
      clock.emit("agentStream", { type: "agent_run_aborted", sessionId, agentRunId });
    } else {
      const text = reason === "deny" ? "已拒绝操控请求。" : "已停止操控。";
      const message = appendMockMessage(db, requireSession(db, sessionId), "assistant", text, agentRunId);
      clock.emit("agentStream", { type: "agent_run_finished", sessionId, agentRunId, resultEventIds: [message.id] });
    }
  }
  function ask(current: NonNullable<typeof call>) {
    const { sessionId, agentRunId, toolCallId, requestId, details } = current;
    const pending = { requestId, toolName: "computer_use", summary: "操控电脑", reason: details.purpose };
    const preview = { kind: "generic", title: "操控电脑", content: "" } as const;
    db.pendingApprovals.set(sessionId, [{
      ...pending, createdAt: Date.now(), expiresAt: Date.now() + 3_600_000, recovery: { agentRunId, toolCallId, preview },
    }]);
    clock.emit("agentStream", { type: "tool_approval_required", sessionId, agentRunId, toolCallId, preview, ...pending });
  }
  function begin(sessionId: string, agentRunId: string, submissionId: string, userInput: string) {
    const calendar = userInput.includes("日历");
    const name = calendar ? "日历" : "备忘录";
    const purpose = calendar ? "查看周三的设计走查安排。" : "在项目周报里添加「已核对」标记。";
    const windows = !calendar && (approval === "multi" || approval === "allowed") ? ["项目周报 · 设计组", "项目周报 · 开发组"] : [];
    const direct = approval === "direct" || approval === "keyboard";
    const alreadyAllowed = direct || granted.has(name) || requireSession(db, sessionId).permissionMode === "full-access";
    const requestId = db.nextId("approval");
    const toolCallId = db.nextId("call");
    call = { sessionId, agentRunId, toolCallId, requestId, details: { name, purpose, windows, alreadyAllowed,
      ...(direct ? { direct: { action: approval === "direct" ? "click" as const : "type" as const, canGuide: approval === "direct" } } : {}),
      ...(approval === "open" && !alreadyAllowed ? { needsOpen: true, openAndControl: true } : {}) } };
    const revision = (db.tasks.get(sessionId)?.revision ?? 0) + 1;
    const task: TaskRecord = {
      taskId: submissionId, submissionId, content: userInput, acceptedSeq: revision,
      state: "claimed", targetRunId: null, runId: agentRunId, continuationOf: null,
    };
    db.tasks.set(sessionId, {
      ...emptyTaskSnapshot(sessionId), revision, tasks: [task],
      runs: [{ runId: agentRunId, taskId: submissionId, state: "running", configuration: {}, result: null,
        harness: { harnessId: "mock", generationId: "mock", revision: 1 } }],
    });
    clock.emit("agentStream", { type: "agent_run_started", sessionId, agentRunId });
    if (alreadyAllowed && !direct && !windows.length) {
      bind(call);
    } else {
      ask(call);
    }
    return { task, revision, durableSeq: null };
  }
  if (approval && ready() && !params.has("permissions")) {
    if (approval === "allowed" || approval === "auto") granted.add("备忘录");
    const question = "请在备忘录的项目周报里加上「已核对」。";
    const seeded = seedSession(db, { title: "核对项目周报", minutesAgo: 0, turns: [[question, null]] });
    begin(seeded.id, lastRunId(seeded), db.nextId("submission"), question);
  }
  return {
    ...(approval ? {
      tasks: {
        submit: async ({ sessionId, userInput, submissionId, agentRunId }) => {
          const access = await permissions({});
          if (!ready() || !access.screenRecording || !access.accessibility || call || owner) {
            return { status: "submission-failed", acknowledgement: "rejected", message: "请先停止现有操控，或检查插件与系统权限。" };
          }
          const id = agentRunId ?? db.nextId("run");
          appendMockMessage(db, requireSession(db, sessionId), "user", userInput, id);
          return begin(sessionId, id, submissionId, userInput);
        },
        abort: async ({ sessionId, agentRunId }) => {
          if (call?.sessionId !== sessionId || call.agentRunId !== agentRunId) return false;
          finish("abort");
          return true;
        },
      },
      approvals: { submit: async () => ({ ok: false, reason: "请在本机会话中处理操控请求。" }) },
    } : {}),
    app: {
      relaunch: async () => {
        finish("abort");
        loaded = db.settingsV4.settings.tools.plugins?.["computer-use"] === true;
        clock.emit("settingsChanged", { revision: db.settingsV4.revision, changedNamespaces: ["tools"] });
      },
    },
    plugins: {
      list: async () => mockPluginList(db.settingsV4.settings).map(item => item.id === "computer-use" ? { ...item, loaded } : item),
      getBundles: async () => ({
        hostRunning: true, level: "approved", bundles: [], builtinMarks: [], fallback: null,
        fallbackEdit: null, pendingRestart: null, customDisabled: false, customDisabledAtStart: false,
      }),
    },
    models: {
      listUsable: async () => ({ models: mockUsableModels().map((model, index) => index ? model : {
        ...model, capabilities: { ...model.capabilities, input: ["text", "image"], toolUse: "declared" },
      }) }),
    },
    computerUse: {
      permissions,
      resetSystemPermissions: async scope => {
        const access = await permissions({});
        const keys = ["accessibility", "screenRecording"] as const;
        return { reset: keys.filter(key => (scope === "both" || scope === key) && !access[key]), failed: [] };
      },
      resetApplications: async () => {
        granted.clear();
        finish("abort");
        return { ok: true };
      },
      applicationRequest: async ({ sessionId, requestId }) => {
        if (!ready() || approval === "missing" || owner || call?.sessionId !== sessionId || call.requestId !== requestId) return null;
        return call.details;
      },
      decideApplication: async ({ sessionId, requestId, decision, windowIndex }) => {
        const details = await clock.bridge.computerUse.applicationRequest({ sessionId, requestId });
        if (!details || !call || call.requestId !== requestId || owner) throw new Error("Request expired");
        const needsWindow = decision !== "deny" && details.windows.length > 0;
        const approved = details.direct ? decision === "direct-once" || (decision === "guide" && details.direct.canGuide)
          : decision === (details.alreadyAllowed ? "choose" : "always");
        if ((decision !== "deny" && !approved) ||
          (needsWindow ? windowIndex === undefined || !Number.isInteger(windowIndex) || !details.windows[windowIndex] : windowIndex !== undefined)) {
          throw new Error("Invalid choice");
        }
        db.pendingApprovals.delete(sessionId);
        const { toolCallId, agentRunId } = call;
        clock.emit("agentStream", { type: "tool_approval_resolved", sessionId, agentRunId, toolCallId, requestId, decision: decision === "deny" ? "deny" : "once" });
        if (decision === "deny") finish("deny");
        else {
          if (decision === "always") granted.add(details.name);
          bind(call);
        }
        return { ok: true };
      },
      getState: async ({ sessionId }) => {
        if (sessionId === owner && state.status === "waiting" && (call || (db.tasks.get(sessionId)?.revision ?? 0) > selectedAtRevision)) {
          const { mode, title } = state;
          state = pauseOnObservation
            ? { status: "paused", reason: pauseOnObservation, mode, title }
            : { status: "active", mode, title };
          pauseOnObservation = undefined;
        }
        return current(sessionId);
      },
      select: async ({ sessionId, mode = "background" }) => {
        if (!ready() || owner || call) return current(sessionId);
        const access = await permissions({});
        if (!access.screenRecording || !access.accessibility) return { status: "idle", reason: !access.screenRecording ? "screen_denied" : "input_denied" };
        if (picker === "cancel") return { status: "idle", reason: "cancelled" };
        if (picker === "screen" || picker === "input") return { status: "idle", reason: picker === "screen" ? "screen_denied" : "input_denied" };
        if (picker === "busy") return { status: "busy", reason: "busy" };
        if (picker === "disconnect") throw new Error("Mock unavailable");
        owner = sessionId;
        selectedAtRevision = db.tasks.get(sessionId)?.revision ?? 0;
        pauseOnObservation = mode === "background" && (picker === "target_in_use" || picker === "background_unavailable")
          ? picker : undefined;
        state = { status: "waiting", mode, title };
        return state;
      },
      pause: async ({ sessionId }) => {
        if (sessionId === owner && (state.status === "active" || state.status === "waiting")) {
          state = { status: "paused", reason: "paused", mode: state.mode, title: state.title };
        }
        return current(sessionId);
      },
      resume: async ({ sessionId }) => {
        if (sessionId === owner && state.status === "paused") {
          state = { status: "waiting", mode: state.mode, title: state.title };
        }
        return current(sessionId);
      },
      stop: async ({ sessionId }) => {
        if (sessionId === owner || sessionId === call?.sessionId) finish("stop");
        return current(sessionId);
      },
    },
    sessions: {
      readArtifact: async ({ sessionId, artifactPath }) => {
        if (sessionId !== session.id || artifactPath !== frame.artifactId) return { name: "", relativePath: "", size: 0, error: "not_found" };
        const dataUrl = sampleImage();
        return { name: frame.frameId, relativePath: frame.artifactId, dataUrl, size: dataUrl?.length ?? 0, mimeType: "image/png" };
      },
    },
  };
}
