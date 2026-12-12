import type { RuntimeStreamEvent, ToolUiPreview } from "@actspace/shared";
import { isRecord } from "@actspace/shared/host-protocol";
import {
  handCallTarget, handResultOrigin, type AgentLiveEvent, type RuntimeJsonValue, type SessionEventEnvelopeV1,
} from "@actspace/shared/runtime-v2";

/** Only adapt a display copy. The original journal remains a single remote_hand call. */
export function displayCall(event: SessionEventEnvelopeV1): SessionEventEnvelopeV1 {
  const data = event.data;
  if (event.type !== "tool/call" || !isRecord(data) || !isRecord(data.args)) return event;
  const target = handCallTarget(data.name, data.args);
  return target ? { ...event, data: { ...data, name: target.tool, args: isRecord(data.args.args) ? data.args.args : {} } } : event;
}

type Target = { server: string; tool: string };
function label(target: Target, preview?: ToolUiPreview): ToolUiPreview {
  const title = `${target.server} · ${target.tool}`;
  // Keep the actual command intact for approval. Only change its display label.
  if (preview?.kind === "bash") return { ...preview, title, commandPreview: preview.commandPreview ? `${target.server} · ${preview.commandPreview}` : title };
  if (preview?.kind === "generic") return { ...preview, title };
  return { kind: "generic", title, content: preview && "displayText" in preview ? preview.displayText ?? "" : "" };
}

/** One watch, active calls only. Constant work per delta, cleared on completion or disposal. */
export class HandPresentation {
  readonly #targets = new Map<string, Target>();

  input(event: AgentLiveEvent): AgentLiveEvent {
    if (event.kind === "run-state" && ["aborted", "completed", "step-limit", "failed"].includes(event.message)) this.#targets.clear();
    if (!("callId" in event) || event.name !== "remote_hand") return event;
    const key = JSON.stringify([event.agentRunId, event.callId]);
    if (event.kind === "tool-prepared") {
      const target = handCallTarget(event.name, event.arguments);
      if (!target || !isRecord(event.arguments)) return event;
      this.#targets.set(key, target);
      const args: RuntimeJsonValue = event.arguments.args ?? {};
      return { ...event, name: target.tool, arguments: args };
    }
    if (event.kind === "tool-finished") {
      const origin = handResultOrigin(event.name, event.result.detail);
      if (origin) this.#targets.set(key, { server: origin.serverName, tool: origin.tool });
    }
    const target = this.#targets.get(key);
    return target ? { ...event, name: target.tool } : event;
  }

  output(event: RuntimeStreamEvent): RuntimeStreamEvent {
    if (event.type !== "tool_call_streaming" && event.type !== "tool_started" && event.type !== "tool_finished") return event;
    const key = JSON.stringify([event.agentRunId, event.toolCallId]);
    const target = this.#targets.get(key);
    if (!target) return event;
    if (event.type === "tool_finished") this.#targets.delete(key);
    return { ...event, toolName: target.tool, preview: label(target, event.preview) };
  }
}
