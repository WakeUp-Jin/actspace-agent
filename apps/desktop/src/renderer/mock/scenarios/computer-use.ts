/** 选窗、拒权、后台暂停、前台交接和截图回看。只用内存与示意图，绝不读桌面或投递输入。 */
import { COMPUTER_USE_RENDERER_ID, type ComputerUseState, type ComputerUseToolPreview } from "@actspace/shared";
import type { MockClock } from "../clock";
import { mockUsableModels } from "../fixtures";
import type { MockHandlers } from "../handlers";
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
  let loaded = params.get("plugin") !== "off";
  const picker = params.get("picker");
  db.settingsV4.settings.tools.plugins = { ...db.settingsV4.settings.tools.plugins, "computer-use": loaded };
  if (params.get("cursor") === "off") db.settingsV4.settings.tools.computerUseVisualCursor = false;
  const session = seedSession(db, { title: "窗口 A · 设计走查", minutesAgo: 1, turns: [["确认走查时间，再看看最初的截图。", null]] });
  const run = lastRunId(session);
  const rows: ComputerUseToolPreview[] = [
    { action: "screenshot", delivery: "not_sent", frame },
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
  return {
    app: {
      relaunch: async () => {
        clear();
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
      getState: async ({ sessionId }) => {
        if (sessionId === owner && state.status === "waiting" && (db.tasks.get(sessionId)?.revision ?? 0) > selectedAtRevision) {
          const { mode } = state;
          state = pauseOnObservation
            ? { status: "paused", reason: pauseOnObservation, mode, title }
            : { status: "active", mode, title };
          pauseOnObservation = undefined;
        }
        return current(sessionId);
      },
      select: async ({ sessionId, mode = "background" }) => {
        if (!loaded || owner) return current(sessionId);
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
          state = { status: "paused", reason: "paused", mode: state.mode, title };
        }
        return current(sessionId);
      },
      resume: async ({ sessionId }) => {
        if (sessionId === owner && state.status === "paused") {
          state = { status: "waiting", mode: state.mode, title };
        }
        return current(sessionId);
      },
      stop: async ({ sessionId }) => sessionId === owner ? clear() : current(sessionId),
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
