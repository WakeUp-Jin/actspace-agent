import type { ApprovalRequest } from "@actspace/shared/runtime-v2";

export const commandApproval = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  schemaVersion: 1, requestId: "r1", requestedAt: "2026-12-03T00:00:00.000Z", sessionId: "s1", expiresAt: "2099-01-01", agentRunId: "run", agentId: "main", callId: "c1", pluginId: "bash", toolName: "bash",
  definitionDigest: "d", normalizedArgsDigest: "a", reasons: [{ code: "x", message: "重启 nginx" }] as never, resources: [{ kind: "process", noSandbox: true }] as never,
  grantSuggestions: [{ suggestionId: "g1", selector: { kind: "command_prefix", prefix: ["systemctl", "restart"], cwdRoot: "/w" }, lifetime: "session" }] as never, supportedLifetimes: ["once"], ...overrides,
});
