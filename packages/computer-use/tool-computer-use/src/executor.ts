import {
  COMPUTER_USE_LIMITS as limits, COMPUTER_USE_PLUGIN_ID, COMPUTER_USE_TOOL, isComputerUseAction, isFeedbackAction,
  type ComputerUseActionName, type ComputerUseDelivery, type ComputerUseErrorCode, type ComputerUseFrameRecord,
  type ComputerUseHostPort, type ComputerUseLiveAction, type ComputerUseToolPreview, type ComputerUseVisualChange,
} from "@actspace/computer-use";
import type { SessionJournal, ToolImageBlock, ToolImageRecord } from "@actspace/session-journal";
import { COMPUTER_USE_RENDERER_ID, type ContextTextGetter } from "@actspace/shared";
import { TOOL_RESULT_MODEL_OUTPUT_MIN_CHARS, type ToolBodyResult, type ToolExecutor } from "@actspace/tool-runtime";
import { actionLabels } from "./definition.js";

export type ComputerUseDependencies = {
  readonly skill?: string;
  readonly host: ComputerUseHostPort;
  readonly journal: (sessionId: string) => SessionJournal | undefined;
  readonly getText: ContextTextGetter;
  readonly signal: AbortSignal;
};

function renderer(props: ComputerUseToolPreview) {
  return { id: COMPUTER_USE_RENDERER_ID, schemaVersion: 1, props };
}

function coveredAdvice(action: ComputerUseActionName) {
  return action === "wait" ? "message/computer-use/still-covered" : "message/computer-use/covered";
}

function adviceId(action: ComputerUseActionName, code: ComputerUseErrorCode, delivery: ComputerUseDelivery) {
  if (code === "emergency_stop") return "message/computer-use/emergency-stop";
  if (code === "feedback_unavailable") return coveredAdvice(action);
  if (delivery !== "not_sent") return "message/computer-use/no-replay";
  switch (code) {
    case "input_focus_required": return "message/computer-use/input-focus";
    case "vision_required": return "message/computer-use/vision";
    case "frame_unavailable": return "message/computer-use/unavailable";
    case "invalid_action": return "message/computer-use/invalid";
    case "application_changed": return "message/computer-use/restart";
    case "application_not_found": return "message/computer-use/missing";
    case "window_unavailable": return "message/computer-use/window";
    case "image_limit": return "message/computer-use/limit";
    case "target_in_use": case "background_unavailable": return "message/computer-use/background";
    case "out_of_bounds": case "stale_frame": case "capture_failed": case "input_failed":
      return "message/computer-use/observe";
    case "paused": case "not_selected": case "input_denied": case "screen_denied": case "focus_lost":
    case "occluded": case "geometry_changed": case "target_lost": case "invalid_geometry":
      return "message/computer-use/resume";
    default: return "message/computer-use/stop";
  }
}

function failed(
  getText: ContextTextGetter, action: ComputerUseActionName, code: ComputerUseErrorCode,
  delivery: ComputerUseDelivery = "not_sent", retryable = false, requiresOverlay = false,
): ToolBodyResult {
  const advice = getText(code === "feedback_unavailable" && requiresOverlay && delivery === "not_sent"
    ? "message/computer-use/overlay-required" : adviceId(action, code, delivery));
  const message = getText("message/computer-use/failed", { action, code, delivery, advice });
  return {
    status: "failed", modelOutput: [{ type: "text", text: message }], summary: actionLabels[action] + " · " + code,
    failure: { code, message, retryable: retryable && delivery === "not_sent" },
    renderer: renderer({ action, code, delivery }),
  };
}

const visualAdvice = {
  unchanged: "message/computer-use/unchanged",
  settled: "message/computer-use/settled",
  changing: "message/computer-use/changing",
} as const;

function imageResult(getText: ContextTextGetter, record: ComputerUseFrameRecord, historical: boolean, visual?: ComputerUseVisualChange, notice?: string): ToolBodyResult {
  const { sessionId, action, delivery, frameId, capturedAt, width, height, artifact } = record;
  const metadata = { action, delivery, frameId, capturedAt, width, height };
  let text = getText(historical ? "message/computer-use/recall" : "message/computer-use/capture", metadata);
  if (notice) text += " " + notice;
  if (!historical && visual) text += " " + getText(visualAdvice[visual]);
  const block: ToolImageBlock = {
    type: "artifact", artifact, label: frameId,
    imageHistory: { sessionId, pluginId: COMPUTER_USE_PLUGIN_ID, name: COMPUTER_USE_TOOL, kind: historical ? "recall" : "capture", limit: limits.images, ...metadata },
  };
  const displayedAction = historical ? "recall_frame" : action;
  return {
    status: "completed", modelOutput: [{ type: "text", text }, block], artifacts: [artifact],
    summary: actionLabels[displayedAction],
    renderer: renderer({
      action: displayedAction, delivery: historical ? "not_sent" : delivery,
      frame: { frameId, capturedAt, width, height, artifactId: artifact.artifactId, historical },
    }),
  };
}

function isLiveAction(action: string): action is ComputerUseLiveAction["action"] {
  return Object.hasOwn(actionLabels, action) && !["say", "draw", "answer"].includes(action) && action !== "list_frames" && action !== "recall_frame";
}

function original(record: ToolImageRecord | undefined): ComputerUseFrameRecord | undefined {
  if (!record || !isLiveAction(record.action) || record.artifact.mediaType !== "image/png"
    || record.artifact.size > limits.imageBytes || Math.max(record.width, record.height) > limits.imageEdge) return;
  const { sessionId, callId, frameId, capturedAt, width, height, action, delivery, artifact } = record;
  return { sessionId, callId, frameId, capturedAt, width, height, action, delivery, artifact };
}

/** Keep pagination usable even under Tool Runtime's smallest batch allowance.
 * Work is bounded by one page. No paths, artifact IDs or screenshot reads for list_frames. */
function list(getText: ContextTextGetter, records: readonly ToolImageRecord[], nextCursor?: string): ToolBodyResult {
  const rows: string[] = [];
  let chars = 0;
  for (const item of records) {
    const record = original(item);
    if (!record) return failed(getText, "list_frames", "frame_unavailable");
    const row = [record.frameId, record.capturedAt, record.action, record.delivery].join("\t");
    chars += row.length + 1;
    if (chars > TOOL_RESULT_MODEL_OUTPUT_MIN_CHARS - 320) {
      nextCursor = records[rows.length - 1].frameId;
      break;
    }
    rows.push(row);
  }
  const text = getText("message/computer-use/list", { rows: rows.join("\n"), cursor: nextCursor ?? "null" });
  return {
    status: "completed", summary: actionLabels.list_frames, modelOutput: [{ type: "text", text }],
    renderer: renderer({ action: "list_frames", delivery: "not_sent" }),
  };
}

export function computerUseExecutor({ host, journal, getText, signal, skill }: ComputerUseDependencies): ToolExecutor {
  const loaded = new WeakMap<SessionJournal, { run: string; compaction: number }>();
  return { concurrencySafe: false, async execute(args, context) {
    if (!isComputerUseAction(args)) {
      const message = getText("message/computer-use/invalid");
      return { status: "failed", summary: "无效操作", failure: { code: "invalid_action", message, retryable: false }, modelOutput: [{ type: "text", text: message }] };
    }
    const { action } = args;
    const { sessionId, agentRunId, callId } = context;
    const caller = { sessionId, agentRunId, callId, signal: AbortSignal.any([context.signal, signal]) };
    const requiresOverlay = isFeedbackAction(args) || action === "guide" || action === "preview" ||
      (args.action === "screenshot" && !!args.caption) || ("requestDirect" in args && args.requestDirect === true);
    const fail = (code: ComputerUseErrorCode, delivery?: ComputerUseDelivery, retryable?: boolean) =>
      failed(getText, action, code, delivery, retryable, requiresOverlay);
    let delivery: ComputerUseDelivery = "not_sent";
    try {
      if (caller.signal.aborted) return fail("cancelled");
      const denied = host.check(caller, action);
      if (denied) return fail(denied);
      const current = journal(sessionId);
      if (!current) return fail("forbidden");
      const history = current.toolImages.stream(sessionId, COMPUTER_USE_PLUGIN_ID, COMPUTER_USE_TOOL);
      if (args.action === "list_frames") {
        const page = history?.page(args.limit ?? limits.pageSize, args.cursor);
        return !page && args.cursor !== undefined ? fail("frame_unavailable") : list(getText, page?.records ?? [], page?.nextCursor);
      }
      if (args.action === "recall_frame") {
        const record = original(history?.get(args.frameId));
        if (!record || !await host.verifyArtifact(caller, record) || journal(sessionId) !== current) return fail("frame_unavailable");
        return imageResult(getText, record, true);
      }
      if (isFeedbackAction(args)) {
        if (!original(history?.get(args.frameId))) return fail("stale_frame");
        if (!host.feedback) return fail("feedback_unavailable");
        const error = await host.feedback(caller, args);
        if (error) return fail(error);
        if (caller.signal.aborted || journal(sessionId) !== current) return fail("cancelled");
        return {
          status: "completed", summary: actionLabels[action], renderer: renderer({ action, delivery: "not_sent" }),
          modelOutput: [{ type: "text", text: getText("message/computer-use/shown", { frameId: args.frameId }) }],
        };
      }
      // No fallback or replay, including on provider exceptions or artifact write failure.
      if ("frameId" in args) {
        // A rewound or uncommitted capture can still be the controller's last live frame.
        // Require both a visible original in this Journal and the Host's live grant.
        if (!original(history?.get(args.frameId))) return fail("stale_frame");
        delivery = "unknown";
      }
      const result = await host.execute(caller, args);
      if (!result.ok) return fail(result.code, result.delivery, result.retryable);
      delivery = result.delivery;
      const { frameId, capturedAt, width, height, bytes, mediaType } = result.frame;
      if (caller.signal.aborted || journal(sessionId) !== current) return fail("cancelled", delivery);
      const artifact = await context.createArtifact({ bytes, mediaType });
      if (caller.signal.aborted || journal(sessionId) !== current) return fail("cancelled", delivery);
      const compaction = current.latestEvent("compaction/end")?.seq ?? 0;
      const previous = loaded.get(current);
      const inject = skill && (previous?.run !== agentRunId || previous.compaction !== compaction);
      const notice = [
        result.interrupted ? getText(result.refreshed ? "message/computer-use/refresh" : "message/computer-use/handoff", { delivery: result.interrupted })
          : result.guided ? getText("message/computer-use/guided", {}) : "",
        result.frame.overlayHidden ? getText("message/computer-use/overlay-hidden", {}) : "",
        result.frame.occluded ? getText(coveredAdvice(action), {}) : "",
        inject ? "\n" + skill : "",
      ].filter(Boolean).join(" ");
      const observedAction = result.interrupted ? "screenshot" : result.guided ? "guide" : args.action;
      const output = imageResult(getText, { sessionId, callId, frameId, capturedAt, width, height, action: observedAction, delivery, artifact },
        false, result.frame.visual, notice);
      if (inject) loaded.set(current, { run: agentRunId, compaction });
      return output;
    } catch {
      return fail(action === "recall_frame" ? "frame_unavailable" : delivery === "unknown" ? "disconnected" : "capture_failed", delivery);
    }
  } };
}
