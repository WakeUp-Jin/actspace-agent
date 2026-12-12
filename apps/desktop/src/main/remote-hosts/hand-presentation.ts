import { handCommandPreview, redactToolValue } from "@actspace/tool-runtime";
import type { RuntimeStreamEvent, ToolUiPreview } from "@actspace/shared";
import { isRecord } from "@actspace/shared/host-protocol";
import {
  handCallTarget, handResultOrigin, type ApprovalRequest, type AgentLiveEvent, type RuntimeJsonValue, type SessionEventEnvelopeV1,
} from "@actspace/shared/runtime-v2";

// Sanitize before the stream adapter caches prepared arguments for later previews.
function displayArgs(tool: string, args: RuntimeJsonValue): RuntimeJsonValue {
  if (tool !== "bash" || !isRecord(args) || typeof args.command !== "string") return redactToolValue(args);
  const fields = redactToolValue(args, ["/command"]);
  return { ...(isRecord(fields) ? fields : {}), command: handCommandPreview(args.command) };
}

/** Only adapt a display copy. The original journal remains a single remote_hand call. */
export function displayCall(event: SessionEventEnvelopeV1): SessionEventEnvelopeV1 {
  const data = event.data;
  if (event.type !== "tool/call" || !isRecord(data) || !isRecord(data.args)) return event;
  const target = handCallTarget(data.name, data.args);
  return target ? { ...event, data: { ...data, name: target.tool, args: {} } } : event;
}

type Target = { server: string; tool: string; approval?: boolean };
export function labelHandPreview(target: Target, preview?: ToolUiPreview): ToolUiPreview {
  const title = `${target.server} · ${target.tool}`;
  if (preview?.kind === "bash") return { ...preview, title, commandPreview: preview.commandPreview ? `${target.server} · ${preview.commandPreview}` : title };
  if (preview?.kind === "generic") return { ...preview, title };
  // Approval events carry structured origin separately. Keep typed targets
  // and results intact; unapproved calls only have the labelled preview.
  if (target.approval && preview) return preview;
  return { kind: "generic", title, content: preview && "displayText" in preview ? preview.displayText ?? "" : "" };
}

/** One watch, active calls only. Constant work per delta, cleared on completion or disposal. */
export class HandPresentation {
  readonly #targets = new Map<string, Target>();

  rememberApproval({ agentRunId, callId, origin }: ApprovalRequest) {
    if (origin) this.#targets.set(JSON.stringify([agentRunId, callId]), { server: origin.serverName, tool: origin.tool, approval: true });
  }

  input(event: AgentLiveEvent): AgentLiveEvent {
    if (event.kind === "run-state" && ["aborted", "completed", "step-limit", "failed"].includes(event.message)) this.#targets.clear();
    if (!("callId" in event) || event.name !== "remote_hand") return event;
    const key = JSON.stringify([event.agentRunId, event.callId]);
    if (event.kind === "tool-prepared") {
      const target = handCallTarget(event.name, event.arguments);
      if (!target || !isRecord(event.arguments)) return event;
      this.#targets.set(key, target);
      const args = displayArgs(target.tool, event.arguments.args ?? {});
      return { ...event, name: target.tool, arguments: args };
    }
    if (event.kind === "tool-finished") {
      const origin = handResultOrigin(event.name, event.result.detail);
      if (origin) this.#targets.set(key, { server: origin.serverName, tool: origin.tool, approval: this.#targets.get(key)?.approval });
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
    return { ...event, toolName: target.tool, preview: labelHandPreview(target, event.preview) };
  }
}
