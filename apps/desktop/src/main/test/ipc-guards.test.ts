import { describe, expect, it } from "vitest";
import { desktopBridgeContract as contract, type InvokeSpec } from "@actspace/shared/desktop-bridge";
import { IPC_INPUT_GUARDS } from "../ipc/guards";

type Case = { spec: InvokeSpec<unknown, unknown>; valid: unknown[]; invalid: unknown[] };

const computerUseModes = [{ sessionId: "s", mode: "background" }, { sessionId: "s", mode: "foreground" }];
const computerUseSelect = {
  valid: [{ sessionId: "s" }],
  invalid: [
    undefined, {}, { sessionId: " " }, { sessionId: 1 }, { sessionId: "x".repeat(129) },
    { sessionId: "host:WyJoIiwicyJd" }, { sessionId: "s", hostId: "h" },
    { sessionId: "s", windowId: 42 }, { sessionId: "s", grant: "fake" }, { sessionId: "s", visualCursor: false },
    { sessionId: "s", mode: null }, { sessionId: "s", mode: undefined }, { sessionId: "s", mode: "auto" },
    { sessionId: "host:WyJoIiwicyJd", mode: "foreground" }, { sessionId: "s", mode: "background", windowId: 42 },
  ],
};
const computerUse = { ...computerUseSelect, invalid: [...computerUseSelect.invalid, ...computerUseModes] };
const applicationRequest = { sessionId: "s", requestId: "r" };
const invalidRequests = [
  { sessionId: "s" }, { ...applicationRequest, sessionId: "host:WyJoIiwicyJd" },
  { ...applicationRequest, requestId: "" }, { ...applicationRequest, windowId: 42 }, { ...applicationRequest, hostId: "h" },
];

const CASES: Record<string, Case> = {
  "computerUse.permissions": {
    spec: contract.computerUse.permissions,
    valid: [{}, { request: "accessibility" }, { request: "screenRecording" }],
    invalid: [null, [], { request: null }, { request: "all" }, { hostId: "h" }, { request: "screenRecording", sessionId: "s" }],
  },
  "computerUse.resetApplications": {
    spec: contract.computerUse.resetApplications, valid: [{}],
    invalid: [null, undefined, [], { sessionId: "s" }, { hostId: "h" }, { application: "Notes" }],
  },
  "computerUse.applicationRequest": { spec: contract.computerUse.applicationRequest, valid: [applicationRequest], invalid: invalidRequests },
  "computerUse.decideApplication": {
    spec: contract.computerUse.decideApplication,
    valid: [{ ...applicationRequest, decision: "always" }, { ...applicationRequest, decision: "deny" }, { ...applicationRequest, decision: "choose", windowIndex: 0 }],
    invalid: [...invalidRequests.map(request => ({ ...request, decision: "always" })), applicationRequest,
      { ...applicationRequest, decision: "approve" }, { ...applicationRequest, decision: "choose", windowIndex: 32 }],
  },
  "computerUse.getState": { spec: contract.computerUse.getState, ...computerUse },
  "computerUse.select": { spec: contract.computerUse.select, ...computerUseSelect, valid: [...computerUseSelect.valid, ...computerUseModes] },
  "computerUse.pause": { spec: contract.computerUse.pause, ...computerUse },
  "computerUse.resume": { spec: contract.computerUse.resume, ...computerUse },
  "computerUse.stop": { spec: contract.computerUse.stop, ...computerUse },
  "sessions.describeContextPanel": { spec: contract.sessions.describeContextPanel, valid: [{ sessionId: "s" }, { sessionId: "s", consumerId: "c", release: true }], invalid: [null, { sessionId: 2 }, { sessionId: "s", retry: "yes" }] },
  "sessions.listContextPaths": { spec: contract.sessions.listContextPaths, valid: [{ sessionId: "s", revision: "r", visibility: "active" }, { sessionId: "s", revision: "r", visibility: "sleeping", limit: 50 }], invalid: [{ sessionId: "s" }, { sessionId: "s", revision: "r", visibility: "all" }, { sessionId: "s", revision: "r", visibility: "active", limit: -1 }] },
  "sessions.listContextEntries": { spec: contract.sessions.listContextEntries, valid: [{ sessionId: "s", revision: "r", limit: 200 }], invalid: [{ sessionId: "s" }, { sessionId: "s", revision: "r", limit: Infinity }] },
  "sessions.readContextEntry": { spec: contract.sessions.readContextEntry, valid: [{ sessionId: "s", revision: "r", key: "k", offset: 0 }], invalid: [{ sessionId: "s", revision: "r", path: "/etc/passwd" }, { sessionId: "s", revision: "r", key: "k", offset: "1" }] },
  "sessions.listPage": { spec: contract.sessions.listPage, valid: [undefined, {}, { search: "hello", limit: 50 }], invalid: [{ search: "x".repeat(301) }, { limit: 501 }, { pinned: "true" }] },
  "usage.getActivity": { spec: contract.usage.getActivity, valid: [{}, { model: "alpha", providerId: "provider" }, { range: "total", requestRowsPage: { page: 1, limit: 500, cursor: "abc" } }, { workspaceRoot: "/w", utcOffsetMinutes: 330 }], invalid: [null, { kind: "tool_invocation" }, { utcOffsetMinutes: 1.5 }, { utcOffsetMinutes: 2000 }, { workspaceRoot: 1 }, { model: ["alpha"] }, { providerId: "x".repeat(301) }, { search: "x".repeat(301) }, { requestRowsPage: { page: -1 } }, { requestId: "../x" }] },
  "usage.getStatus": { spec: contract.usage.getStatus, valid: [{ requestId: "q-123" }], invalid: [{}, { requestId: "" }, { requestId: 1 }] },
  "usage.cancel": { spec: contract.usage.cancel, valid: [{ requestId: "q-123" }], invalid: [undefined, { requestId: "a b" }] },
  "harnessStats.query": {
    spec: contract.harnessStats.query,
    valid: [
      { requestId: "h-1", kind: "overview", filter: { range: "week", sessionKind: "all" } },
      { requestId: "h-2", kind: "versions", filter: { range: "total", sessionKind: "main", revision: "main@3", mode: "agent" }, compare: { from: "main@2", to: "main@3" } },
    ],
    invalid: [
      undefined,
      { requestId: "h-1", kind: "everything", filter: { range: "week", sessionKind: "all" } },
      { requestId: "h-1", kind: "usage-vs", filter: { range: "year", sessionKind: "all" } },
      { requestId: "h-1", kind: "tools", filter: { range: "week", sessionKind: "all" } },
      { requestId: "h-1", kind: "tools", filter: { range: "week", sessionKind: "robot" } },
      { requestId: "h-1", kind: "tools", filter: { range: "week", sessionKind: "all", model: "x".repeat(2000) } },
    ],
  },
  "harnessStats.cancel": { spec: contract.harnessStats.cancel, valid: [{ requestId: "h-1" }], invalid: [undefined, { requestId: "a b" }] },
  "sessions.create": { spec: contract.sessions.create, valid: [undefined, {}, { runLocation: "worktree", branch: "main", agentForm: "agent" }, { agentId: "agt_1" }, { agentId: null }, { hostId: "host", agentId: "agt_1" }, { hostId: "h1", agentId: "agt_peer_2_h1_agt_main" }], invalid: [null, { runLocation: "invalid" }, { branch: [] }, { agentForm: "plan" }, { hostId: "host", runLocation: "worktree" }, { agentId: 3 }, { agentId: "" }, { hostId: "h1", agentId: "agt_peer_2_h2_agt_main" }] },
  "workspaces.readFile": { spec: contract.workspaces.readFile, valid: [{ relativePath: "a.ts" }, { workspaceRoot: "/w", relativePath: "a.ts" }], invalid: [undefined, { workspaceRoot: "/w" }, { relativePath: 1 }] },
  "workspaces.statFile": { spec: contract.workspaces.statFile, valid: [{ workspaceRoot: null, relativePath: "a.ts" }], invalid: [{ relativePath: ["a"] }] },
  "workspaces.listFileApplications": { spec: contract.workspaces.listFileApplications, valid: [{ relativePath: "a.docx" }], invalid: [{}, { relativePath: 1 }] },
  "workspaces.openFile": { spec: contract.workspaces.openFile, valid: [{ relativePath: "a.docx", action: "open" }, { workspaceRoot: "/w", relativePath: "a.docx", action: "open", applicationId: "/Applications/Pages.app" }, { relativePath: "a.docx", action: "reveal" }], invalid: [{ relativePath: "a.docx" }, { relativePath: "a.docx", action: "run" }, { relativePath: "a.docx", action: "open", applicationId: 1 }] },
  "workspaces.listMarkdownFiles": { spec: contract.workspaces.listMarkdownFiles, valid: [{ workspaceRoot: "/w" }], invalid: [null, {}, { workspaceRoot: 0 }] },
  "workspaces.writeMarkdownFile": { spec: contract.workspaces.writeMarkdownFile, valid: [{ workspaceRoot: "/w", relativePath: "a.md", content: "" }], invalid: [null, { workspaceRoot: "/w", relativePath: "a.md" }, { workspaceRoot: "/w", relativePath: "a.md", content: 1 }] },
  "sessions.readArtifact": { spec: contract.sessions.readArtifact, valid: [{ sessionId: "s", artifactPath: "out.png" }], invalid: [{ sessionId: "s" }] },
  "sessions.openSideChat": { spec: contract.sessions.openSideChat, valid: [{ parentSessionId: "s" }], invalid: [{ parentSessionId: 1 }, {}] },
  "sessions.listSideChats": { spec: contract.sessions.listSideChats, valid: [{ parentSessionId: "s" }], invalid: [{ sessionId: "s" }] },
  "workspaces.createFolder": { spec: contract.workspaces.createFolder, valid: [{ parentRoot: "/w", name: "new" }], invalid: [{ parentRoot: "/w" }, "new"] },
  "workspaces.openInIde": { spec: contract.workspaces.openInIde, valid: [{ workspaceId: "w1" }], invalid: [{ workspaceId: 1 }] },
  "workspaces.setVisibility": { spec: contract.workspaces.setVisibility, valid: [{ workspaceId: "w1", hidden: true }], invalid: [{ workspaceId: "w1", hidden: "yes" }] },
  "workspaces.getGitContext": { spec: contract.workspaces.getGitContext, valid: [undefined, {}, { workspaceRoot: "/w" }], invalid: [{ workspaceRoot: 1 }, "x"] },
  "sessions.setWorkspace": { spec: contract.sessions.setWorkspace, valid: [{ sessionId: "s", workspaceRoot: "/w" }, { sessionId: "s", workspaceId: "w1" }], invalid: [{ workspaceRoot: "/w" }] },
  "dialogs.selectWorkspaceDirectory": { spec: contract.dialogs.selectWorkspaceDirectory, valid: [undefined, { registerWorkspace: true }], invalid: [{ registerWorkspace: "true" }] },
  "settings.update": { spec: contract.settings.update, valid: [{}, { defaultModelId: null }], invalid: [null, [], "x"] },
  "settings.updateV4": {
    spec: contract.settings.updateV4,
    valid: [{ expectedRevision: "r1", namespace: "general", patch: {} },
      { expectedRevision: "r1", namespace: "tools", patch: { computerUseVisualCursor: false } }],
    invalid: [{ expectedRevision: "r1", namespace: "general" }, { expectedRevision: 1, namespace: "general", patch: {} },
      { expectedRevision: "r1", namespace: "tools", patch: { computerUseVisualCursor: "false" } }],
  },
  "settings.writeSystemPrompt": { spec: contract.settings.writeSystemPrompt, valid: [{ content: "" }], invalid: [{ content: null }] },
  "hosts.sshHosts": { spec: contract.hosts.sshHosts, valid: [undefined], invalid: [null, {}, "x"] },
  "hosts.addByCode": { spec: contract.hosts.addByCode, valid: [{ code: "actspace://10.0.0.5:4317/K7QD-M2XP" }, { code: "x", requestId: "p1" }, { code: "x", address: "203.0.113.9" }, { code: "x", sshAlias: "EV" }, { code: "x", sshAlias: "" }], invalid: [undefined, { code: 1 }, { code: "x", requestId: 1 }, { code: "x", address: 1 }, { code: "x", sshAlias: 1 }, "actspace://x"] },
  "hosts.setHandEnabled": { spec: contract.hosts.setHandEnabled, valid: [{ connectionId: "c1", enabled: false }], invalid: [undefined, { connectionId: "c1" }, { connectionId: "c1", enabled: "yes" }] },
  "hosts.cancelPairing": { spec: contract.hosts.cancelPairing, valid: [{ requestId: "p1" }], invalid: [undefined, { requestId: 1 }] },
  "hosts.remove": { spec: contract.hosts.remove, valid: ["c1"], invalid: [{ id: "c1" }] },
  "hosts.reconnect": { spec: contract.hosts.reconnect, valid: ["c1"], invalid: [1] },
  "hosts.activate": { spec: contract.hosts.activate, valid: [null, "host:s1"], invalid: [undefined, 1] },
  "hosts.preview": { spec: contract.hosts.preview, valid: [{ hostId: "h", sessionId: "s", artifactId: "a" }], invalid: [{ hostId: "h", sessionId: "s" }] },
  "hosts.download": { spec: contract.hosts.download, valid: [{ hostId: "h", sessionId: "s", artifactId: "a" }], invalid: [{ hostId: "h", sessionId: 1, artifactId: "a" }] },
  "hosts.modelSources": { spec: contract.hosts.modelSources, valid: [undefined], invalid: [{}, "x"] },
  "hosts.setModel": {
    spec: contract.hosts.setModel,
    valid: [
      { hostId: "h", requestId: "r1", source: null },
      { hostId: "h", requestId: "r1", source: { kind: "local", providerId: "openrouter", connectionId: "c1", model: "deepseek-chat" } },
      { hostId: "h", requestId: "r1", source: { kind: "manual", type: "anthropic-messages", baseUrl: "https://relay.example", authScheme: "bearer", model: "m", key: "sk-x" } },
    ],
    invalid: [
      undefined, { hostId: "h", requestId: "r1" }, { hostId: "h", source: null }, { hostId: 1, requestId: "r1", source: null },
      { hostId: "h", requestId: "r1", source: { kind: "local", providerId: "nope", connectionId: "c1", model: "m" } },
      { hostId: "h", requestId: "r1", source: { kind: "manual", type: "other", baseUrl: "https://x", model: "m", key: "k" } },
      { hostId: "h", requestId: "r1", source: { kind: "manual", type: "openai-completions", baseUrl: "https://x", authScheme: "basic", model: "m", key: "k" } },
      { hostId: "h", requestId: "r1", source: { kind: "manual", type: "openai-completions", baseUrl: "https://x", model: "m", key: "k".repeat(5000) } },
      { hostId: "h", requestId: "r1", source: { kind: "other" } },
    ],
  },
  "hosts.call": { spec: contract.hosts.call,
    valid: [{ hostId: "h", method: "host.describe", params: {} },
      { hostId: "h", method: "spaces.stopMember", params: { spaceId: "s", agentId: "a" } }],
    invalid: [{ hostId: "h", method: "auth.pair", params: {} }, { hostId: "h", method: "modelConnections.applyRemote", params: {} },
      { hostId: "h", method: "spaces.markViewed", params: { spaceId: "s", sessionId: "join-1" } },
      { hostId: "h", method: "spaces.sendMember", params: { spaceId: "s", agentId: "a", input: "go" } },
      { hostId: "h", method: "sessions.unobserve", params: { subscriptionId: "s" } }, { hostId: "h", method: "sessions.observe", params: {} },
      { hostId: "", method: "host.describe", params: {} }, { hostId: "h", method: "nope", params: {} }, { hostId: "h", method: "host.describe", params: null }],
  },
  // 资源监控、任务与审批
  "resourceMonitor.watch": { spec: contract.resourceMonitor.watch, valid: [true, false], invalid: [undefined, "true", 1] },
  "tasks.command": {
    spec: contract.tasks.command,
    valid: [
      { sessionId: "s", op: "snapshot" },
      { sessionId: "s", op: "configure", configuration: { model: "m", thinkingEnabled: true, speed: "fast", reasoningEffort: "high", selectedSkillIds: ["a"] } },
      { sessionId: "s", op: "designate", taskId: "t", runId: null, revision: 3 },
      { sessionId: "s", op: "cancel", taskId: "t", revision: 0 },
      { sessionId: "s", op: "move", taskId: "t", beforeTaskId: "u", revision: 1 },
      { sessionId: "s", op: "resume", revision: 2 },
      { sessionId: "s", op: "stop", runId: "r" },
    ],
    invalid: [undefined, { op: "snapshot" }, { sessionId: "s", op: "delete" }, { sessionId: "s", op: "configure", configuration: { speed: "turbo" } }, { sessionId: "s", op: "configure", configuration: { reasoningEffort: "turbo" } }, { sessionId: "s", op: "designate", taskId: "t", runId: 1, revision: 3 }, { sessionId: "s", op: "cancel", taskId: "t", revision: -1 }, { sessionId: "s", op: "stop" }],
  },
  "tasks.submit": { spec: contract.tasks.submit, valid: [{ sessionId: "s", submissionId: "u", userInput: "hi" }, { sessionId: "s", submissionId: "u", userInput: "", attachments: [], rewind: { runId: "r", expectedThroughSeq: 4, expectedHistoryGeneration: 0, configuration: { model: "p/m", thinkingEnabled: true, speed: "fast" } }, agentRunId: "a" }, { sessionId: "s", submissionId: "u", userInput: "hi", rewind: { runId: "r", expectedThroughSeq: 4 } }], invalid: [undefined, { sessionId: "s", userInput: "hi" }, { sessionId: "s", submissionId: "u", userInput: 1 }, { sessionId: "s", submissionId: "u", userInput: "hi", attachments: {} }, { sessionId: "s", submissionId: "u", userInput: "hi", rewind: { runId: "r" } }, { sessionId: "s", submissionId: "u", userInput: "hi", rewind: { runId: "r", expectedThroughSeq: 4, expectedHistoryGeneration: -1 } }, { sessionId: "s", submissionId: "u", userInput: "hi", rewind: { runId: "r", expectedThroughSeq: 4, configuration: { model: "p/m", thinkingEnabled: true, speed: "slow" } } }, { sessionId: "s", submissionId: "u", userInput: "hi", rewind: { runId: "r", expectedThroughSeq: 4, expectedHistoryGeneration: null } }] },
  "tasks.abort": { spec: contract.tasks.abort, valid: [{ sessionId: "s", agentRunId: "r" }], invalid: [{ sessionId: "s" }, { agentRunId: "r" }] },
  "tasks.listBackground": { spec: contract.tasks.listBackground, valid: [{ sessionId: "s" }], invalid: [undefined, {}, "s"] },
  "tasks.readBackgroundOutput": { spec: contract.tasks.readBackgroundOutput, valid: [{ sessionId: "s", taskId: "t" }], invalid: [{ sessionId: "s" }] },
  "tasks.stopBackground": { spec: contract.tasks.stopBackground, valid: [{ sessionId: "s", taskId: "t" }], invalid: [{ sessionId: "s", taskId: 1 }] },
  "approvals.submit": { spec: contract.approvals.submit, valid: [{ requestId: "r", hostId: "h", decision: "full-access" }, { requestId: "r", decision: "once" }, { requestId: "r", hostId: "h", decision: "deny" }, { requestId: "r", decision: "deny", reason: "不要联网" }, { requestId: "r", decision: "session", suggestionId: "g" }], invalid: [{ requestId: "r", decision: "full-access" }, undefined, { decision: "once" }, { requestId: "r", decision: "always" }, { requestId: "r", decision: "session" }, { requestId: "r", decision: "deny", reason: 1 }] },
  "plugins.setBundleEnabled": { spec: contract.plugins.setBundleEnabled, valid: [{ bundle: "weather-tool", enabled: true }, { bundle: "a", enabled: false }], invalid: [undefined, { bundle: "weather-tool" }, { bundle: "../x", enabled: true }, { bundle: "", enabled: true }, { bundle: "b", enabled: "yes" }] },
  "approvals.listPending": { spec: contract.approvals.listPending, valid: [undefined, {}, { sessionId: "s" }], invalid: [{ sessionId: 1 }, "s"] },
  // 会话
  "sessions.list": { spec: contract.sessions.list, valid: [undefined, {}, { archived: true }], invalid: [{ archived: "yes" }, null] },
  "sessions.get": { spec: contract.sessions.get, valid: [{ sessionId: "s" }], invalid: [undefined, {}, { sessionId: 1 }] },
  "sessions.getPage": { spec: contract.sessions.getPage, valid: [{ sessionId: "s" }, { sessionId: "s", beforeSeq: 10, includeToolDetails: true, maxWindowEvents: 200, maxWindowBytes: 1024 }], invalid: [{}, { sessionId: "s", beforeSeq: -1 }, { sessionId: "s", maxWindowEvents: 0 }, { sessionId: "s", includeToolDetails: "yes" }] },
  "sessions.getProjectionSnapshot": { spec: contract.sessions.getProjectionSnapshot, valid: [{ sessionId: "s", afterSeq: 0 }], invalid: [{ sessionId: "s", afterSeq: 1.5 }] },
  "sessions.getObservation": { spec: contract.sessions.getObservation, valid: [{ sessionId: "s" }], invalid: [{ sessionId: null }] },
  "sessions.getToolDetail": { spec: contract.sessions.getToolDetail, valid: [{ sessionId: "s", callId: "c" }], invalid: [{ sessionId: "s" }] },
  "sessions.getPreview": { spec: contract.sessions.getPreview, valid: [{ sessionId: "s" }], invalid: ["s"] },
  "sessions.getSubagents": { spec: contract.sessions.getSubagents, valid: [{ sessionId: "s" }], invalid: [{}] },
  "sessions.getSubAgentTranscript": { spec: contract.sessions.getSubAgentTranscript, valid: [{ transcriptRef: { kind: "subagent_transcript", sessionId: "s", agentRunId: "", runId: "r" } }, { transcriptRef: { kind: "subagent_transcript", sessionId: "s", agentRunId: "a", runId: "r", path: "/p" } }], invalid: [undefined, { transcriptRef: { kind: "file", sessionId: "s", agentRunId: "a", runId: "r" } }, { transcriptRef: { kind: "subagent_transcript", sessionId: "s" } }] },
  "sessions.liveOutput": { spec: contract.sessions.liveOutput, valid: [{ sessionId: "s" }], invalid: [null] },
  "sessions.interruptSubagent": { spec: contract.sessions.interruptSubagent, valid: [{ sessionId: "s", agentId: "a" }], invalid: [{ sessionId: "s" }] },
  "sessions.revealSubagentRecord": { spec: contract.sessions.revealSubagentRecord, valid: [{ sessionId: "s", agentId: "a" }], invalid: [{ agentId: "a" }] },
  "sessions.openAttachment": { spec: contract.sessions.openAttachment, valid: [{ sessionId: "s", artifactId: "a", action: "open" }, { sessionId: "s", artifactId: "a", action: "open", applicationId: "/Applications/X.app" }, { sessionId: "s", artifactId: "a", action: "reveal" }], invalid: [undefined, { sessionId: "s", action: "open" }, { sessionId: "s", artifactId: "a" }, { sessionId: "s", artifactId: "a", action: "delete" }, { sessionId: "s", artifactId: 1, action: "open" }] },
  "sessions.fork": { spec: contract.sessions.fork, valid: [{ sessionId: "s" }, { sessionId: "s", turnId: "t" }], invalid: [{}, { sessionId: "s", turnId: 1 }] },
  "sessions.pin": { spec: contract.sessions.pin, valid: [{ sessionId: "s", pinned: true }], invalid: [{ sessionId: "s" }, { sessionId: "s", pinned: "yes" }] },
  "sessions.rename": { spec: contract.sessions.rename, valid: [{ sessionId: "s", title: "" }, { sessionId: "s", title: "New" }], invalid: [{ sessionId: "s" }, { sessionId: "s", title: null }] },
  "sessions.setPermissionMode": { spec: contract.sessions.setPermissionMode, valid: [{ sessionId: "s", mode: "default" }, { sessionId: "s", mode: "full-access" }, { sessionId: "s", mode: "auto-review" }], invalid: [{ sessionId: "s", mode: "yolo" }, { sessionId: "s" }] },
  "sessions.setAgentMode": { spec: contract.sessions.setAgentMode, valid: [{ sessionId: "s", mode: "chat" }, { sessionId: "s", mode: "plan", expectedRevision: 2 }], invalid: [{ sessionId: "s", mode: "build" }, { sessionId: "s", mode: "agent", expectedRevision: "2" }] },
  "sessions.archive": { spec: contract.sessions.archive, valid: [{ sessionId: "s", archived: false }], invalid: [{ sessionId: "s", archived: 0 }] },
  "sessions.archiveMany": { spec: contract.sessions.archiveMany, valid: [{ sessionIds: [] }, { sessionIds: ["a", "b"] }], invalid: [{ sessionIds: "a" }, { sessionIds: ["a", 1] }, {}] },
  // 对话框
  "dialogs.selectFiles": { spec: contract.dialogs.selectFiles, valid: [undefined, {}, { remote: true }, { documents: true }], invalid: [{ remote: "yes" }, { documents: "yes" }, "x"] },
  "dialogs.importComposerImage": { spec: contract.dialogs.importComposerImage, valid: [{ name: "a.png", bytes: new Uint8Array(0) }, { name: "a.png", mimeType: "image/png", bytes: new Uint8Array([1]) }], invalid: [undefined, { name: "a.png", bytes: [1, 2] }, { name: "a.png", bytes: "AQ==" }, { bytes: new Uint8Array(0) }] },
  "dialogs.showArtifactContextMenu": { spec: contract.dialogs.showArtifactContextMenu, valid: [{ kind: "session_image", sessionId: "s", artifactPath: "a.png" }, { kind: "workspace_file", relativePath: "a.md" }, { kind: "workspace_file", workspaceRoot: "/w", relativePath: "a.md" }], invalid: [undefined, { kind: "url", href: "x" }, { kind: "session_image", sessionId: "s" }, { kind: "workspace_file", workspaceRoot: "/w" }] },
  // 工作区 Git
  "workspaces.getEnvironment": { spec: contract.workspaces.getEnvironment, valid: [undefined, {}, { workspaceRoot: "/w" }], invalid: [{ workspaceRoot: 1 }, "x"] },
  "workspaces.createBranch": { spec: contract.workspaces.createBranch, valid: [{ branchName: "feat" }, { workspaceRoot: "/w", branchName: "feat" }], invalid: [undefined, {}, { branchName: 1 }] },
  "workspaces.switchBranch": { spec: contract.workspaces.switchBranch, valid: [{ workspaceRoot: "/w", branchName: "main" }], invalid: [{ workspaceRoot: "/w" }] },
  "workspaces.commit": { spec: contract.workspaces.commit, valid: [{}, { workspaceRoot: "/w", message: "m", includeUnstagedChanges: true, branchName: "b" }], invalid: [undefined, { message: 1 }, { includeUnstagedChanges: "yes" }] },
  "workspaces.push": { spec: contract.workspaces.push, valid: [{}, { remote: "origin" }], invalid: [{ remote: ["origin"] }] },
  "workspaces.commitAndPush": { spec: contract.workspaces.commitAndPush, valid: [{ message: "m", remote: "origin" }], invalid: [{ message: "m", remote: 1 }] },
  "workspaces.openInTool": { spec: contract.workspaces.openInTool, valid: [{ toolId: "finder" }, { workspaceRoot: "/w", toolId: "vscode", relativePath: "src" }], invalid: [{}, { toolId: "notepad" }, { toolId: "finder", relativePath: 1 }] },
  // Review
  "review.getSnapshot": { spec: contract.review.getSnapshot, valid: [{ selection: { kind: "uncommitted" } }, { workspaceRoot: "/w", sessionId: "s", selection: { kind: "commit", sha: "abc" }, options: { ignoreWhitespaceChanges: true } }], invalid: [undefined, {}, { selection: { kind: "everything" } }, { selection: { kind: "branch", branch: 1 } }] },
  "review.refreshSnapshot": { spec: contract.review.refreshSnapshot, valid: [{ workspaceId: "w", selection: { kind: "staged" } }], invalid: [{ selection: "staged" }] },
  "review.getFileDiffs": { spec: contract.review.getFileDiffs, valid: [{ snapshotId: "n", expectedGeneration: 1, requests: [] }, { snapshotId: "n", expectedGeneration: 0, requests: [{ fileId: "f", contextLines: 3 }] }], invalid: [{ snapshotId: "n", requests: [] }, { snapshotId: "n", expectedGeneration: 1, requests: [{ contextLines: 3 }] }, { snapshotId: "n", expectedGeneration: 1, requests: [{ fileId: "f", contextLines: -1 }] }] },
  "review.getFileContents": { spec: contract.review.getFileContents, valid: [{ snapshotId: "n", expectedGeneration: 1, fileIds: ["f"] }], invalid: [{ snapshotId: "n", expectedGeneration: 1 }, { snapshotId: "n", expectedGeneration: 1, fileIds: "f" }] },
  "review.listBranches": { spec: contract.review.listBranches, valid: [{}, { workspaceRoot: "/w" }], invalid: [undefined, { workspaceRoot: 1 }] },
  "review.listCommits": { spec: contract.review.listCommits, valid: [{ sessionId: "s" }], invalid: [null, { sessionId: 1 }] },
  // 设置与模型
  "settings.updateImageGeneration": { spec: contract.settings.updateImageGeneration, valid: [{ baseUrl: "https://x", model: "m" }, { apiKey: "k", baseUrl: "https://x", model: "m" }], invalid: [undefined, { model: "m" }, { apiKey: 1, baseUrl: "https://x", model: "m" }] },
  "quickOpen.updateShortcut": { spec: contract.quickOpen.updateShortcut, valid: [{}, { enabled: true }, { accelerator: "Cmd+K", target: { kind: "automatic" } }, { target: { kind: "session", sessionId: "s" } }], invalid: [undefined, { enabled: "yes" }, { target: { kind: "file" } }, { accelerator: "Cmd+K", extra: true }] },
  "providers.setKey": { spec: contract.providers.setKey, valid: [{ provider: "deepseek", apiKey: "k" }, { provider: "tavily", apiKey: "k" }, { provider: "image-generation", apiKey: "k" }, { provider: "speech-minimax", apiKey: "k" }], invalid: [undefined, { provider: "openai", apiKey: "k" }, { provider: "deepseek" }, { provider: "deepseek", apiKey: 1 }] },
  "providers.clearKey": { spec: contract.providers.clearKey, valid: [{ provider: "kimi" }], invalid: [{ provider: "nope" }, {}] },
  "models.listUsable": { spec: contract.models.listUsable, valid: [{ purpose: "chat" }, { purpose: "vision" }], invalid: [undefined, {}, { purpose: "subagent" }] },
  "modelConnections.probe": { spec: contract.modelConnections.probe, valid: [{ kind: "saved", connectionId: "c" }, { kind: "draft", draft: { templateId: "t", apiKey: "k" } }, { kind: "draft", draft: { templateId: "t", apiKey: "k", protocol: "openai-responses", baseUrl: "https://x", proxy: {} } }], invalid: [undefined, { kind: "saved" }, { kind: "draft", draft: { templateId: "t" } }, { kind: "draft", draft: { templateId: "t", apiKey: "k", protocol: "grpc" } }] },
  "modelConnections.create": { spec: contract.modelConnections.create, valid: [{ templateId: "t", apiKey: "k", models: [] }, { templateId: "t", apiKey: "k", multiplier: 1.5, resolvedAuth: "bearer", models: [{ apiModel: "m", overrides: { label: "x" } }] }], invalid: [{ templateId: "t", apiKey: "k" }, { templateId: "t", apiKey: "k", models: [{}] }, { templateId: "t", apiKey: "k", models: [], resolvedAuth: "basic" }, { templateId: "t", apiKey: "k", models: [], probe: { ok: true } }] },
  "modelConnections.update": { spec: contract.modelConnections.update, valid: [{ connectionId: "c" }, { connectionId: "c", label: "L", enabled: false, managementKey: null }, { connectionId: "c", promptCacheMode: "long" }], invalid: [{}, { connectionId: "c", enabled: "no" }, { connectionId: "c", protocol: "grpc" }, { connectionId: "c", promptCacheMode: "2h" }, { connectionId: "c", probe: { ok: true, checkedAt: "2026-11-12T01:02:03.004Z" } }] },
  "modelConnections.remove": { spec: contract.modelConnections.remove, valid: [{ connectionId: "c" }], invalid: ["c", {}] },
  "modelConnections.addModels": { spec: contract.modelConnections.addModels, valid: [{ connectionId: "c", models: [{ apiModel: "m" }] }], invalid: [{ connectionId: "c" }, { connectionId: "c", models: [{ apiModel: 1 }] }] },
  "modelConnections.updateModel": { spec: contract.modelConnections.updateModel, valid: [{ key: "deepseek:chat", overrides: null }, { key: "custom:m", overrides: { label: "x" } }], invalid: [{ key: "deepseek", overrides: null }, { key: "deepseek:chat" }, { key: "deepseek:chat", overrides: "x" }] },
  "modelConnections.removeModel": { spec: contract.modelConnections.removeModel, valid: [{ key: "kimi:k2" }], invalid: [{ key: "k2" }, {}] },
  "modelConnections.preview": { spec: contract.modelConnections.preview, valid: [{ apiModel: "m" }, { apiModel: "m", connectionId: "c", templateId: "t", protocol: "anthropic-messages", multiplier: 2, overrides: {} }], invalid: [{}, { apiModel: "m", multiplier: "2" }, { apiModel: "m", overrides: [] }] },
  "modelConnections.updatePurposes": { spec: contract.modelConnections.updatePurposes, valid: [{}, { chat: { model: "deepseek:chat", thinking: "high" } }, { subagent: { model: null, thinking: null } }], invalid: [undefined, { chat: { model: "deepseek:chat" } }, { chat: { model: "chat", thinking: null } }, { nope: { model: null, thinking: null } }, { chat: { model: null, thinking: "turbo" } }] },
  "modelConnections.getBalance": { spec: contract.modelConnections.getBalance, valid: [{ connectionId: "c" }], invalid: [{ connectionId: 1 }] },
  // 插件
  "englishLearning.setTarget": { spec: contract.englishLearning.setTarget, valid: [{ enabled: false, sessionId: null }, { enabled: true, sessionId: "s" }], invalid: [undefined, { enabled: true }, { enabled: "yes", sessionId: "s" }, { enabled: true, sessionId: 1 }] },
  "browserBridge.selectInstance": { spec: contract.browserBridge.selectInstance, valid: ["i1"], invalid: [null, 1] },
  "skills.list": { spec: contract.skills.list, valid: [undefined, {}, { workspaceRoot: "/w" }], invalid: [{ workspaceRoot: 1 }] },
  "skills.uninstall": { spec: contract.skills.uninstall, valid: [{ directory: "/d" }], invalid: [{}, "/d"] },
  "harnessEvolution.getEdit": { spec: contract.harnessEvolution.getEdit, valid: ["fix-grep"], invalid: [undefined, "", 1, {}, "a b", "../x"] },
  "harnessEvolution.retry": { spec: contract.harnessEvolution.retry, valid: ["fix-grep"], invalid: [undefined, "", 1, {}] },
  "harnessEvolution.decide": {
    spec: contract.harnessEvolution.decide,
    valid: [{ id: "fix-grep", decision: "approve" }, { id: "fix-grep", decision: "reject" }, { id: "fix-grep", decision: "reject", reason: "不需要" }],
    invalid: [undefined, {}, { id: "fix-grep" }, { id: "fix-grep", decision: "maybe" }, { id: "", decision: "approve" }, { id: "fix-grep", decision: "approve", reason: "x" }, { id: "fix-grep", decision: "reject", reason: "x".repeat(501) }, "fix-grep"],
  },
  "harnessEvolution.setSettings": {
    spec: contract.harnessEvolution.setSettings,
    valid: [{}, { schedule: { time: "03:30" } }, { evaluation: { trialsPerTask: 3 } }, { evaluation: { place: "modal" } }, { evaluation: { place: "daytona" } }],
    invalid: [undefined, "x", { schedule: { time: "3am" } }, { evaluation: { trialsPerTask: 0 } }, { evaluation: { place: "mars" } }, { evaluation: { place: "cloud" } }, { evaluation: { cloudConfirmed: true } }, { unknown: 1 }],
  },
  "harnessEvolution.installHarbor": { spec: contract.harnessEvolution.installHarbor, valid: [{}, { proxyUrl: "" }, { proxyUrl: "http://127.0.0.1:7897" }, { proxyUrl: "HTTPS://a" }], invalid: [undefined, "x", [], { proxyUrl: 1 }, { proxyUrl: "ftp://x" }, { proxyUrl: "http://a".padEnd(4097, "a") }, { proxyUrl: "http://a", extra: 1 }] },
  "harnessEvolution.disconnectEvaluationProvider": { spec: contract.harnessEvolution.disconnectEvaluationProvider, valid: [{ provider: "modal" }, { provider: "daytona" }], invalid: [undefined, "modal", {}, { provider: "e2b" }, { provider: "modal", extra: 1 }] },
  "harnessEvolution.connectEvaluationProvider": {
    spec: contract.harnessEvolution.connectEvaluationProvider,
    valid: [{ provider: "modal" }, { provider: "modal", tokenId: "ak-FAKE", tokenSecret: "as-FAKE" }, { provider: "daytona", apiKey: "dtn_fake", apiUrl: "https://example.test/api" }],
    invalid: [undefined, "modal", {}, { provider: "e2b" }, { provider: "modal", tokenId: "ak-FAKE" }, { provider: "daytona", apiUrl: "ftp://x" }, { provider: "modal", extra: 1 }],
  },
  // 自进化：按 Agent 筛选
  "harnessEvolution.overview": { spec: contract.harnessEvolution.overview, valid: [undefined, {}, { agentId: "agt_1" }, { agentId: null }], invalid: [null, "agt_1", { agentId: 1 }] },
  "harnessEvolution.listEdits": { spec: contract.harnessEvolution.listEdits, valid: [undefined, {}, { agentId: "agt_1" }], invalid: [null, { agentId: [] }] },
  "harnessEvolution.history": { spec: contract.harnessEvolution.history, valid: [undefined, {}, { agentId: "agt_1" }], invalid: [0, { agentId: {} }] },
  // 名册、Space、订阅（Space V1）
  "agents.list": { spec: contract.agents.list, valid: [undefined, {}, { scope: "global" }, { scope: "all" }], invalid: [null, { scope: "local" }, "all"] },
  "agents.get": { spec: contract.agents.get, valid: ["agt_1"], invalid: [undefined, "", 1, { agentId: "agt_1" }, "x".repeat(257)] },
  "agents.detail": { spec: contract.agents.detail, valid: ["agt_1"], invalid: [undefined, "", null] },
  "agents.create": { spec: contract.agents.create, valid: [{ name: "研究员" }, { name: "研究员", description: "查资料", avatar: 3, model: { model: "anthropic:claude-x", thinking: null } }, { name: "a", model: null }], invalid: [undefined, {}, { name: 1 }, { name: "a", avatar: -1 }, { name: "a", avatar: 1.5 }, { name: "a", model: { model: "nocolon", thinking: null } }, { name: "a", model: { model: "p:m", thinking: "huge" } }] },
  "agents.update": { spec: contract.agents.update, valid: [{ agentId: "agt_1", patch: {} }, { agentId: "agt_1", patch: { name: "新名字", model: null } }, { agentId: "agt_codex", patch: { engineModel: { model: "gpt-6.1-sol", effort: "high" } } }, { agentId: "agt_codex", patch: { engineModel: {} } }], invalid: [{ agentId: "agt_1" }, { patch: {} }, { agentId: "agt_1", patch: { avatar: "3" } }, { agentId: "", patch: {} }, { agentId: "agt_codex", patch: { engineModel: { effort: 3 } } }, { agentId: "agt_codex", patch: { engineModel: null } }] },
  "engines.getPath": { spec: contract.engines.getPath, valid: ["claude-code", "codex"], invalid: [undefined, "other", "/usr/bin/claude", { engine: "codex", path: "/x" }] },
  "engines.selectPath": { spec: contract.engines.selectPath, valid: ["claude-code", "codex"], invalid: [undefined, "other", "/usr/bin/claude", { engine: "codex", path: "/x" }] },
  "engines.resetPath": { spec: contract.engines.resetPath, valid: ["claude-code", "codex"], invalid: [undefined, "other", "/usr/bin/claude", { engine: "codex", path: "/x" }] },
  "engines.detect": { spec: contract.engines.detect, valid: [{ engine: "codex" }, { engine: "claude-code" }], invalid: [undefined, {}, { engine: "gemini" }, { engine: 1 }] },
  "engines.models": { spec: contract.engines.models, valid: [{ engine: "codex" }], invalid: [undefined, { engine: "" }] },
  "agents.promote": { spec: contract.agents.promote, valid: [{ agentId: "agt_1" }, { agentId: "agt_1", name: "安全员" }], invalid: [{}, { agentId: "agt_1", name: 1 }, "agt_1"] },
  "agents.previewDelete": { spec: contract.agents.previewDelete, valid: ["agt_1"], invalid: [undefined, 1] },
  "agents.delete": { spec: contract.agents.delete, valid: ["agt_1"], invalid: [undefined, ["agt_1"]] },
  "agents.watch": { spec: contract.agents.watch, valid: [true, false], invalid: [undefined, "true", 1, null] },
  "spaces.get": { spec: contract.spaces.get, valid: ["spc_1"], invalid: [undefined, "", { spaceId: "spc_1" }] },
  "spaces.create": { spec: contract.spaces.create, valid: [{ name: "发布" }, { name: "发布", instructions: "规矩", workDir: "/w", avatar: 2, memberAgentIds: ["agt_1"], coordinatorModel: { model: "p:m", thinking: "high" } }, { name: "发布", coordinatorModel: null }], invalid: [undefined, {}, { name: "a", memberAgentIds: [1] }, { name: "a", avatar: "2" }, { name: "a", coordinatorModel: { model: "m", thinking: null } }] },
  "spaces.update": { spec: contract.spaces.update, valid: [{ spaceId: "spc_1", patch: {} }, { spaceId: "spc_1", patch: { name: "x", workDir: null, coordinatorModel: null } }, { spaceId: "spc_1", patch: { memberPermission: "auto-review" } }, { spaceId: "spc_1", patch: { memberPermission: "full-access" } }, { spaceId: "spc_1", patch: { memberPermission: "default" } }], invalid: [{ spaceId: "spc_1" }, { patch: {} }, { spaceId: "spc_1", patch: { name: 1 } }, { spaceId: "spc_1", patch: { memberPermission: "yolo" } }, { spaceId: "spc_1", patch: { memberPermission: null } }, { spaceId: "spc_1", patch: { memberPermission: 1 } }] },
  "spaces.setServerMode": { spec: contract.spaces.setServerMode, valid: [{ spaceId: "spc_1", agentId: "agt_peer_2_h1_agt_main", mode: "hand" }, { spaceId: "spc_1", agentId: "agt_peer_2_h1_agt_main", mode: "agent" }], invalid: [{ spaceId: "spc_1", agentId: "agt_peer_2_h1_agt_main" }, { spaceId: "spc_1", agentId: "agt_peer_2_h1_agt_main", mode: "open" }, { agentId: "agt_peer_2_h1_agt_main", mode: "hand" }] },
  "spaces.addMember": { spec: contract.spaces.addMember, valid: [{ spaceId: "spc_1", agentId: "agt_1" }], invalid: [{ spaceId: "spc_1" }, { spaceId: "spc_1", agentId: 1 }] },
  "spaces.removeMember": { spec: contract.spaces.removeMember, valid: [{ spaceId: "spc_1", agentId: "agt_1" }], invalid: [{ agentId: "agt_1" }] },
  "spaces.previewArchive": { spec: contract.spaces.previewArchive, valid: ["spc_1"], invalid: [undefined] },
  "spaces.archive": { spec: contract.spaces.archive, valid: ["spc_1"], invalid: [1] },
  "spaces.restore": { spec: contract.spaces.restore, valid: ["spc_1"], invalid: [null] },
  "spaces.previewDelete": { spec: contract.spaces.previewDelete, valid: ["spc_1"], invalid: [{}] },
  "spaces.delete": { spec: contract.spaces.delete, valid: ["spc_1"], invalid: [undefined] },
  "spaces.messages": { spec: contract.spaces.messages, valid: [{ spaceId: "spc_1" }, { spaceId: "spc_1", before: 40, limit: 50 }, { spaceId: "spc_1", before: null }], invalid: [{}, { spaceId: "spc_1", limit: 0 }, { spaceId: "spc_1", limit: 501 }, { spaceId: "spc_1", before: -1 }, { spaceId: "spc_1", before: "5" }] },
  "spaces.stats": { spec: contract.spaces.stats, valid: ["spc_1"], invalid: [undefined, ""] },
  "spaces.library": { spec: contract.spaces.library, valid: ["spc_1"], invalid: [undefined] },
  "spaces.revealLibraryFile": { spec: contract.spaces.revealLibraryFile, valid: [{ spaceId: "spc_1", path: "/work/report.md" }, { spaceId: "spc_1", path: "/work/docs/a b.md" }], invalid: [{ spaceId: "spc_1" }, { spaceId: "spc_1", path: "" }, { spaceId: "spc_1", path: "a\0b" }, { spaceId: "spc_1", path: 1 }, { spaceId: "spc_1", path: "x".repeat(1025) }] },
  "spaces.markViewed": { spec: contract.spaces.markViewed, valid: [{ spaceId: "s", viewId: "join-1" }, { spaceId: "s", viewId: "ses_1" }],
    invalid: [undefined, "ses_1", { sessionId: "join-1" }, { spaceId: "s", viewId: "" }] },
  "spaces.sendMember": { spec: contract.spaces.sendMember, valid: [{ spaceId: "s", agentId: "a", input: "hi", requestId: "i" }],
    invalid: [{ spaceId: "s", agentId: "a", input: "hi" }, { spaceId: "s", agentId: "a", input: " ", requestId: "i" }] },
  "spaces.stopMember": { spec: contract.spaces.stopMember, valid: [{ spaceId: "s", agentId: "a" }, { spaceId: "s", agentId: "a", callId: "i" }],
    invalid: [{ spaceId: "s", agentId: "a", callId: null }, { spaceId: "s", agentId: "a", sessionId: "sid" }] },
  "spaces.setMemberPermission": { spec: contract.spaces.setMemberPermission, valid: [{ spaceId: "s", agentId: "a", version: 0, permissionMode: "default" }],
    invalid: [{ spaceId: "s", agentId: "a", version: -1, permissionMode: "default" }, { spaceId: "s", agentId: "a", version: 1, permissionMode: "yes" }] },
  "spaces.dismissKeep": { spec: contract.spaces.dismissKeep, valid: [{ spaceId: "spc_1", agentId: "agt_1" }], invalid: [{ spaceId: "spc_1" }] },
  "spaces.board": { spec: contract.spaces.board, valid: ["spc_1"], invalid: [undefined] },
  "spaces.watchList": { spec: contract.spaces.watchList, valid: [true, false], invalid: [undefined, "yes"] },
  "spaces.observe": { spec: contract.spaces.observe, valid: ["spc_1"], invalid: [undefined, ""] },
  "spaces.unobserve": { spec: contract.spaces.unobserve, valid: ["spc_1"], invalid: [undefined, 2] },
  "subscriptions.list": { spec: contract.subscriptions.list, valid: ["spc_1"], invalid: [undefined] },
  "subscriptions.create": { spec: contract.subscriptions.create, valid: [{ spaceId: "spc_1", input: { name: "每日", source: "schedule" } }, { spaceId: "spc_1", input: { name: "hook", source: "webhook", filter: { a: 1 }, replyAllowed: true, secret: "", createdBy: "proposal" } }], invalid: [{ spaceId: "spc_1" }, { spaceId: "spc_1", input: { name: "x" } }, { spaceId: "spc_1", input: { name: "x", source: "s", secret: 1 } }, { spaceId: "spc_1", input: { name: "x", source: "s", createdBy: "agent" } }] },
  "subscriptions.update": { spec: contract.subscriptions.update, valid: [{ spaceId: "spc_1", subscriptionId: "sub_1", patch: { enabled: false } }, { spaceId: "spc_1", subscriptionId: "sub_1", patch: { secret: "" } }], invalid: [{ spaceId: "spc_1", subscriptionId: "sub_1" }, { spaceId: "spc_1", patch: {} }, { spaceId: "spc_1", subscriptionId: "sub_1", patch: { enabled: "no" } }] },
  "subscriptions.delete": { spec: contract.subscriptions.delete, valid: [{ spaceId: "spc_1", subscriptionId: "sub_1" }], invalid: [{ spaceId: "spc_1" }] },
  "subscriptions.test": { spec: contract.subscriptions.test, valid: [{ source: "github", input: { filter: {} } }, { source: "feishu", input: { filter: {}, account: { id: "a", name: "n", config: {}, secret: "s" } } }], invalid: [{ source: "github" }, { input: { filter: {} } }, { source: "github", input: {} }, { source: "github", input: { filter: {}, account: { id: "a" } } }] },
  "subscriptions.saveChannel": { spec: contract.subscriptions.saveChannel, valid: [{ kind: "feishu", config: { appId: "x" }, spaceId: "spc_1" }, { id: "acc_1", kind: "feishu", name: "n", config: {}, secret: "", spaceId: "spc_1", routes: { oc_1: "spc_2" }, filter: {}, replyAllowed: false }, { kind: "feishu", config: {}, spaceId: "spc_1", routes: null }], invalid: [undefined, { kind: "feishu", config: {} }, { kind: "feishu", config: {}, spaceId: "" }, { kind: "feishu", spaceId: "spc_1" }, { kind: "feishu", config: {}, spaceId: "spc_1", secret: 1 }, { kind: "feishu", config: {}, spaceId: "spc_1", routes: "oc_1" }, { kind: "feishu", config: {}, spaceId: "spc_1", routes: { oc_1: 2 } }, { kind: "feishu", config: {}, spaceId: "spc_1", routes: ["oc_1"] }, { kind: 1, config: {}, spaceId: "spc_1" }] },
  "subscriptions.deleteChannel": { spec: contract.subscriptions.deleteChannel, valid: ["acc_1"], invalid: [undefined, ""] },
  "subscriptions.routeTargets": { spec: contract.subscriptions.routeTargets, valid: [{ kind: "feishu", account: { id: "", name: "", config: { appId: "a" }, secret: "s" } }, { kind: "feishu", account: { id: "acc_1", name: "n", config: {} } }], invalid: [undefined, { kind: "feishu" }, { account: { id: "a", name: "n", config: {} } }, { kind: "feishu", account: { id: "a" } }, { kind: "feishu", account: { id: "a", name: "n", config: {}, secret: 1 } }, { kind: "", account: { id: "a", name: "n", config: {} } }] },
  "subscriptions.listProposals": { spec: contract.subscriptions.listProposals, valid: ["spc_1"], invalid: [undefined] },
  "subscriptions.decideProposal": { spec: contract.subscriptions.decideProposal, valid: [{ spaceId: "spc_1", proposalId: "p1", decision: { decision: "reject" } }, { spaceId: "spc_1", proposalId: "p1", decision: { decision: "approve", subscription: { name: "x", source: "github" } } }], invalid: [{ spaceId: "spc_1", proposalId: "p1" }, { spaceId: "spc_1", proposalId: "p1", decision: { decision: "maybe" } }, { spaceId: "spc_1", proposalId: "p1", decision: { decision: "approve" } }, { spaceId: "spc_1", proposalId: "p1", decision: { decision: "approve", subscription: { name: 1, source: "g" } } }] },
  "subscriptions.retryReply": { spec: contract.subscriptions.retryReply, valid: [{ spaceId: "spc_1", eventId: "evt-1" }], invalid: [undefined, { spaceId: "spc_1" }, { spaceId: "spc_1", eventId: "" }, { spaceId: 1, eventId: "e" }] },
};

/** 无入参通道只接受 undefined。 */
const NO_INPUT_SPECS: InvokeSpec<unknown, unknown>[] = [
  contract.app.getLocalServiceNotice, contract.app.retryLocalService,
  contract.app.getBootstrapState, contract.app.relaunch, contract.resourceMonitor.copySnapshot, contract.dialogs.selectImages, contract.workspaces.list, contract.workspaces.listOpenTools,
  contract.harnessStats.getStatus, contract.settings.get, contract.settings.getV4, contract.settings.readSystemPrompt, contract.settings.getSearchUsage,
  contract.quickOpen.consume, contract.quickOpen.getShortcutStatus, contract.modelConnections.list, contract.englishLearning.getState, contract.englishLearning.stopSpeech,
  contract.englishLearning.previewSpeech, contract.browserBridge.getStatus, contract.browserBridge.connect, contract.browserBridge.prepareUpdate, contract.browserBridge.disconnect,
  contract.browserBridge.openExtensions, contract.browserBridge.revealExtensionDirectory, contract.browserBridge.installNativeHost,
  contract.browserBridge.selectSourceExtension, contract.browserBridge.switchToBundledExtension, contract.browserBridge.installFromRepo, contract.plugins.list, contract.plugins.getBundles,
  contract.pythonRuntime.getStatus, contract.pythonRuntime.installExtension, contract.skills.install,
  contract.updates.getState, contract.updates.selectSource, contract.updates.start, contract.hosts.list, contract.hosts.handList,
  contract.harnessEvolution.runNow, contract.harnessEvolution.stop,
  contract.spaces.list, contract.subscriptions.sources, contract.subscriptions.listChannels,
  contract.harnessEvolution.lastRunSession, contract.harnessEvolution.getSettings, contract.harnessEvolution.checkEnvironment,
];
for (const spec of NO_INPUT_SPECS) CASES[`no-input ${spec.channel}`] = { spec, valid: [undefined], invalid: [null, {}, "x", 0] };

const contractInvokeChannels = Object.values(contract).flatMap(domain => Object.values(domain).filter(spec => spec.kind === "invoke").map(spec => spec.channel));

describe("IPC input guards", () => {
  it("registers a guard for every invoke member of the contract", () => {
    expect([...IPC_INPUT_GUARDS.keys()].sort()).toEqual([...contractInvokeChannels].sort());
  });

  it("has a case for every guarded channel", () => {
    expect(Object.values(CASES).map(({ spec }) => spec.channel).sort()).toEqual([...IPC_INPUT_GUARDS.keys()].sort());
  });

  for (const [name, { spec, valid, invalid }] of Object.entries(CASES)) {
    it(`${name} accepts well-formed input and rejects malformed input`, () => {
      const guard = IPC_INPUT_GUARDS.get(spec.channel)!;
      for (const input of valid) expect(guard(input), JSON.stringify(input)).toBeNull();
      for (const input of invalid) expect(guard(input), JSON.stringify(input) ?? "undefined").toEqual(expect.any(String));
    });
  }
});
