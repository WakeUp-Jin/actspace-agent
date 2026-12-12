import type { HostResult, HostSessionPage } from "../src/host-protocol";

// Compare pages only within the same source service and session.
export function historySample(early: HostSessionPage, initial: HostResult<"sessions.observe">) {
  const previous: number = early.snapshot.historyGeneration;
  const current: number = initial.snapshot.observation.snapshot.historyGeneration;
  return { previous, current, sameHistory: previous === current };
}

type Approval = Extract<import("../src/session/stream-events").RuntimeStreamEvent, { type: "tool_approval_required" }>;
export const localApproval: Approval = {
  type: "tool_approval_required", sessionId: "s", agentRunId: "run", toolCallId: "call",
  toolName: "read_file", requestId: "request", summary: "read", reason: "outside workspace",
};
export const borrowedApproval: Approval = {
  ...localApproval, toolName: "remote_hand",
  origin: { serverId: "host", serverName: "Example", tool: "read_file" },
  preview: { kind: "read", filePath: "[REDACTED].txt", displayText: "read" },
};
