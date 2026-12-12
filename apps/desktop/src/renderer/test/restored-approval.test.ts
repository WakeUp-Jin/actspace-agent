import { describe, expect, it } from "vitest";
import { createEmptyStreamingState } from "@actspace/client/live";
import type { PendingApprovalInfo } from "@actspace/shared";
import { attachRestoredApproval, carryPendingApprovals } from "../session/restored-approval";

// 窗口第三轮必改 1：恢复和同轮重置时保留借手审批顶层的 origin，批准后运行行还能认出服务和实际工具。
const origin = { serverId: "ev2", serverName: "RiverLab", tool: "read_file" };
const readPreview = { kind: "read" as const, filePath: "", displayText: "Read" };
const pending = (kind: "read" | "bash", extra: Partial<PendingApprovalInfo> = {}): PendingApprovalInfo => ({
  requestId: "r1", toolName: "remote_hand", reason: "r", summary: "s", createdAt: 1, expiresAt: Date.now() + 60_000, origin,
  recovery: { agentRunId: "run", toolCallId: "c1", preview: kind === "read" ? readPreview : { kind: "bash", status: "pending", title: "Bash command", command: "ls", sandboxed: false } },
  ...extra,
}) as PendingApprovalInfo;
const originOf = (state: ReturnType<typeof createEmptyStreamingState>, id = "c1") => (state.activeTools.get(id) as { origin?: unknown } | undefined)?.origin;
const second = (id: string, call: string) => pending("read", { requestId: id, recovery: { agentRunId: "run", toolCallId: call, preview: readPreview } });

describe("attachRestoredApproval", () => {
  it("keeps the origin of a borrowed non-Bash approval on the tool entry, with the approval facts", () => {
    const state = createEmptyStreamingState();
    attachRestoredApproval(state, pending("read"));
    expect(state.activeTools.get("c1")).toMatchObject({ approvalPending: true, approvalRequestId: "r1" });
    expect(originOf(state)).toEqual(origin);
  });

  it("does not add an origin to a Bash row (its title already names the server and the tool) or to a local approval", () => {
    const bash = createEmptyStreamingState();
    attachRestoredApproval(bash, pending("bash"));
    expect(originOf(bash)).toBeUndefined();
    const local = createEmptyStreamingState();
    attachRestoredApproval(local, pending("read", { origin: undefined }));
    expect(originOf(local)).toBeUndefined();
    expect(local.activeTools.get("c1")).toMatchObject({ approvalPending: true });
  });

  it("is idempotent for the same request", () => {
    const state = createEmptyStreamingState();
    attachRestoredApproval(state, pending("read"));
    attachRestoredApproval(state, pending("read"));
    expect(state.activeTools.size).toBe(1);
    expect(state.segments.filter((segment) => segment.type === "tool")).toHaveLength(1);
    expect(originOf(state)).toEqual(origin);
  });
});

describe("carryPendingApprovals", () => {
  it("carries a still-pending approval, with its origin, into the reset state", () => {
    const from = createEmptyStreamingState();
    attachRestoredApproval(from, pending("read"));
    const to = createEmptyStreamingState();
    carryPendingApprovals(from, to, new Set());
    expect(to.activeTools.get("c1")).toMatchObject({ approvalPending: true, approvalRequestId: "r1" });
    expect(originOf(to)).toEqual(origin);
  });

  it("does not carry settled, finished or non-pending tools", () => {
    const from = createEmptyStreamingState();
    attachRestoredApproval(from, pending("read"));
    attachRestoredApproval(from, second("r2", "c2"));
    attachRestoredApproval(from, second("r3", "c3"));
    from.activeTools.get("c2")!.terminalStatus = "completed";
    const to = createEmptyStreamingState();
    carryPendingApprovals(from, to, new Set(["r3"]));
    expect([...to.activeTools.keys()]).toEqual(["c1"]);
  });
});
