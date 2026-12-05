import { afterEach, expect, it, vi } from "vitest";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { ChatAttachmentValidationError } from "../runtime-v2/runtime-registry";
const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>() }));
vi.mock("electron", () => ({ dialog: {}, nativeImage: {}, nativeTheme: {}, ipcMain: {
  handle: (channel: string, listener: (...args: any[]) => any) => handlers.set(channel, listener),
  removeHandler: (channel: string) => handlers.delete(channel), on: vi.fn(), removeListener: vi.fn(),
} }));
import { registerFixedRendererIpc, type FixedRendererIpcOptions } from "../runtime-v2/fixed-renderer-ipc";
import { trustedWindow } from "./ipc-sender-fixture";

const trusted = trustedWindow();
import { PendingApprovalRegistry } from "../approval-registry";
afterEach(() => handlers.clear());
it("returns a serializable rejection before starting a turn and identifies the selected attachment", async () => {
  const submitTask = vi.fn();
  const importChatAttachments = vi.fn().mockRejectedValue(new ChatAttachmentValidationError({ code: "invalid_utf8", fileName: "bad.txt" }, 1));
  const registration = registerFixedRendererIpc({
    roots: { dataRoot: "/tmp/chat-admission", workspaceRoot: "/work" },
    registry: {
      taskCommand: async () => ({ snapshot: { tasks: [] } }), subscribe: () => () => {}, subscribeRendererStream: () => () => {}, inspectSession: async () => ({ agentMode: "chat" }), importChatAttachments, submitTask },
    settings: { subscribeV4Changes: () => () => {} },
    getMainWindow: () => trusted.window,
  } as unknown as FixedRendererIpcOptions);
  const input = { sessionId: "chat", submissionId: "run", userInput: "keep", attachments: [
    { id: "good", name: "good.txt", path: "/fixture/good.txt", kind: "file" },
    { id: "bad", name: "bad.txt", path: "/fixture/bad.txt", kind: "file" },
  ] };
  try {
    const handler = handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.submitTask)!;
    const result = await handler(trusted.event, input);
    expect(JSON.parse(JSON.stringify(result))).toEqual({ status: "submission-failed", acknowledgement: "rejected", message: "附件校验失败，请检查后重试。", attachmentIssue: { code: "invalid_utf8", fileName: "bad.txt", attachmentId: "bad" } });
    expect(submitTask).not.toHaveBeenCalled();
    importChatAttachments.mockRejectedValueOnce(new ChatAttachmentValidationError({ code: "total_text_too_large", limit: 256000 }, undefined, [130000, 130000]));
    expect(await handler(trusted.event, input)).toMatchObject({ attachmentIssue: { textCharacterCounts: { good: 130000, bad: 130000 } } });
    importChatAttachments.mockRejectedValueOnce(new Error("store unavailable"));
    expect(await handler(trusted.event, input)).toMatchObject({ status: "submission-failed", acknowledgement: "rejected", message: expect.stringContaining("store unavailable") });
    expect(submitTask).not.toHaveBeenCalled();
  } finally { registration.dispose(); }
});

it.each(["agent", "plan"])("rejects %s preparation failures but keeps admission reply loss uncertain", async mode => {
  const submitTask = vi.fn().mockRejectedValue(new Error("reply lost after admission"));
  const rollbackImportedAttachments = vi.fn().mockResolvedValue(undefined);
  const importAttachment = vi.fn()
    .mockResolvedValueOnce({ artifactId: "valid", mimeType: "image/png", name: "visible.png" })
    .mockRejectedValueOnce(new Error("Attachment exceeds the 20 MiB limit."));
  const registration = registerFixedRendererIpc({
    roots: { dataRoot: "/tmp/attachment-admission", workspaceRoot: "/work" },
    registry: {
      taskCommand: async () => ({ snapshot: { tasks: [] } }), subscribe: () => () => {}, subscribeRendererStream: () => () => {},
      inspectSession: async () => ({ agentMode: mode }), importAttachment, rollbackImportedAttachments, submitTask,
    },
    settings: { subscribeV4Changes: () => () => {} },
    getMainWindow: () => trusted.window,
  } as unknown as FixedRendererIpcOptions);
  try {
    const handler = handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.submitTask)!;
    const input = { sessionId: "session", submissionId: "attempt", userInput: "keep body", attachments: [
      { id: "valid", name: "visible.png", path: "/fixture/visible.png", kind: "image" },
      { id: "large", name: "oversized.png", path: "/fixture/oversized.png", kind: "image" },
    ] };
    expect(await handler(trusted.event, input)).toMatchObject({
      status: "submission-failed", acknowledgement: "rejected", message: expect.stringContaining("20 MiB"),
    });
    expect(submitTask).not.toHaveBeenCalled();
    expect(rollbackImportedAttachments).toHaveBeenCalledExactlyOnceWith("session", ["valid"]);
    // A failure after the admission boundary may already have persisted the Task.
    await expect(handler(trusted.event, { ...input, attachments: [] })).rejects.toThrow("reply lost after admission");
    expect(submitTask).toHaveBeenCalledTimes(1);
  } finally { registration.dispose(); }
});

it("recovers the accepted call preview and excludes approvals resolved while reading it", async () => {
  const approvals = new PendingApprovalRegistry();
  const request = { id: "approval", sessionId: "s", agentRunId: "r", toolCallId: "c", toolName: "read_file", args: { resources: [{ kind: "file", path: "/outside/fixture.txt" }] }, summary: "Read fixture", reason: "outside workspace", createdAt: Date.now() };
  const decision = approvals.waitForDecision(request);
  const detail = { snapshot: { workspaceRoot: "/work" }, journal: [{ type: "tool/call", data: { callId: "c", args: { path: "/outside/fixture.txt" } } }] };
  const browseToolDetail = vi.fn(async () => detail);
  const registration = registerFixedRendererIpc({
    roots: { dataRoot: "/tmp/approval-recovery", workspaceRoot: "/work" }, approvals,
    registry: {
      taskCommand: async () => ({ snapshot: { tasks: [] } }), subscribe: () => () => {}, subscribeRendererStream: () => () => {}, browseToolDetail },
    settings: { subscribeV4Changes: () => () => {} },
    getMainWindow: () => trusted.window,
  } as unknown as FixedRendererIpcOptions);
  try {
    const handler = handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.listPendingApprovals)!;
    expect(await handler(trusted.event, { sessionId: "s" })).toEqual([expect.objectContaining({ recovery: expect.objectContaining({ agentRunId: "r", toolCallId: "c", preview: expect.objectContaining({ kind: "read", filePath: "/outside/fixture.txt" }) }) })]);
    let release!: (value: typeof detail) => void;
    browseToolDetail.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const reading = handler(trusted.event, { sessionId: "s" });
    approvals.decide("approval", "deny"); release(detail);
    expect(await reading).toEqual([]);
    await decision;
  } finally { approvals.expireAll(); registration.dispose(); }
});

it("lists a pending remote tool approval under the server's original tool name with its origin", async () => {
  const approvals = new PendingApprovalRegistry();
  const origin = { serverId: "host-1", serverName: "ubuntu-dev", tool: "bash" };
  const base = { sessionId: "s", agentRunId: "r", args: { resources: [] }, summary: "ls", reason: "ask", createdAt: Date.now() };
  const acceptedArgs = { command: "ls", intent: "列出文件", justification: "审批后查看目录" };
  const remote = approvals.waitForDecision({ ...base, id: "remote", toolCallId: "c1", toolName: "ubuntu-dev__bash", origin });
  const local = approvals.waitForDecision({ ...base, id: "local", toolCallId: "c2", toolName: "bash" });
  const registration = registerFixedRendererIpc({
    roots: { dataRoot: "/tmp/approval-origin", workspaceRoot: "/work" }, approvals,
    registry: { taskCommand: async () => ({ snapshot: { tasks: [] } }), subscribe: () => () => {}, subscribeRendererStream: () => () => {}, browseToolDetail: async (_sessionId: string, callId: string) => ({ snapshot: {}, journal: [{ type: "tool/call", data: { callId, args: acceptedArgs } }] }) },
    settings: { subscribeV4Changes: () => () => {} },
    getMainWindow: () => trusted.window,
  } as unknown as FixedRendererIpcOptions);
  try {
    const handler = handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.listPendingApprovals)!;
    const pending = await handler(trusted.event, { sessionId: "s" }) as { id?: string; requestId?: string; toolName: string; origin?: unknown }[];
    expect(pending).toEqual([expect.objectContaining({ command: "ls", recovery: expect.objectContaining({ preview: expect.objectContaining(acceptedArgs) }) }), expect.objectContaining({ command: "ls", recovery: expect.objectContaining({ preview: expect.objectContaining(acceptedArgs) }) })]);
    expect(pending.map(item => item.toolName)).toEqual(["bash", "bash"]);
    expect(pending.filter(item => item.origin !== undefined)).toEqual([expect.objectContaining({ toolName: "bash", origin })]);
  } finally { approvals.expireAll(); registration.dispose(); await Promise.allSettled([remote, local]); }
});
