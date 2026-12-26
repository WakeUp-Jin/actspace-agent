import { describe, expect, it } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import type { RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatSession } from "../sessions/chat.js";
import { toolEntryToBlock } from "../live/stream-blocks.js";
import { toolPreview } from "../sessions/tool-card.js";

const TIME = "2026-12-25T00:00:00.000Z";
const LONG = "汇报正文。".repeat(100);

function envelope(seq: number, type: string, data: SessionEventEnvelopeV1["data"], surface: SessionEventEnvelopeV1["surface"] = null): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: TIME, source: { ownerPluginId: "@actspace/core" }, data, surface, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } };
}

/** 一次已完成的调用：`deferred` 时按首屏快照的样子去掉参数和结果详情，只在 `assistant/message` 里留参数原文。 */
function history(name: string, args: Record<string, string>, summary: string, detail: unknown[] = [], deferred = false): MessageBlock {
  const call = { callId: "c", name };
  const journal = [
    envelope(0, "assistant/message", { messageId: "a", content: [{ type: "tool-call", callId: "c", name, arguments: JSON.stringify(args) }] }, { kind: "append" }),
    envelope(1, "tool/call", deferred ? call : { ...call, args }),
    envelope(2, "tool/result", { callId: "c", status: "completed", summary, ...(deferred ? {} : { detail }) } as SessionEventEnvelopeV1["data"], { kind: "append" }),
  ];
  const snapshot = {
    kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: TIME, updatedAt: TIME, workspaceRoot: null, throughJournalSeq: 2, permissionMode: "default", accessState: "read-write",
    agentForm: "agent", metadata: { title: null, pinned: false, archived: false },
    messages: [{ kind: "assistant", messageId: "a", content: journal[0]!.data }, { kind: "tool-result", messageId: "r", callId: "c", content: "" }],
    tools: [{ name, callId: "c", state: "completed", summary, failure: null, artifacts: [], detail: [], modelOutput: null }],
    pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    activity: { turnCount: 1, completedTurnCount: 1, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  } as unknown as RuntimeSessionSnapshot;
  const block = projectChatSession(snapshot, journal, "/w").messageBlocks.find(item => item.kind !== "thinking" && item.kind !== "assistant");
  return block!;
}

describe("history rows stay Chinese when the stored summary is English", () => {
  it.each([
    ["read_file", { path: "a.ts" }, "Read a.ts", "读取 a.ts"],
    ["list_directory", { path: "src" }, "Listed src", "列出 src"],
    ["grep", { pattern: "payMethod", path: "src" }, "Found 3 matches", "搜索 payMethod · src"],
    ["glob", { pattern: "**/*.ts" }, "Found 4 files", "查找 **/*.ts"],
    ["web_search", { query: "q" }, "Searched web", "搜索网页 q"],
    ["delete_file", { path: "dir/notes.md" }, "Deleted notes.md", "删除 notes.md"],
  ])("%s", (name, args, summary, text) => {
    expect(history(name, args as Record<string, string>, summary)).toMatchObject({ displayText: text });
  });
});

describe("background task tools", () => {
  it.each([["task_output", "查看后台输出"], ["task_list", "查看后台任务"], ["task_stop", "停止后台任务"]])("%s shows only a Chinese title; a failure keeps its reason", (name, title) => {
    const call = { args: { taskId: "bash_1" } };
    const body = { summary: "Background task running", modelOutput: [{ type: "text", text: "task_id: bash_1" }] };
    expect(toolPreview(name, undefined, { status: "completed", ...body }, call, undefined, "s", "run")).toMatchObject({ kind: "generic", title, content: "" });
    expect(toolPreview(name, undefined, { status: "failed", summary: "Task not found", failure: { message: "Task not found" } }, call, undefined, "s", "run")).toMatchObject({ title, content: "Task not found" });
  });
});

describe("space fields", () => {
  const cases = [
    ["report_to_user", { text: LONG }, [], { tool: "report_to_user", text: LONG }],
    ["message_agents", { text: "开工" }, [{ label: "result", value: { messageId: "m-1" } }], { tool: "message_agents", text: "开工", messageId: "m-1" }],
    ["assign_task", { title: "T" }, [{ label: "result", value: { taskId: "T1" } }], { tool: "assign_task", taskId: "T1" }],
    ["reply_external", { eventId: "e-1", text: "好" }, [], { tool: "reply_external", text: "好", eventId: "e-1" }],
  ] as const;

  it.each(cases)("%s: live and history carry the same fields", (name, args, detail, space) => {
    const call = { args: { ...args } };
    const preview = toolPreview(name, undefined, { status: "completed", detail: [...detail] } as never, call, undefined, "s", "run");
    expect(toolEntryToBlock("c", { toolName: name, preview, finished: true, isError: false }, "t")).toMatchObject({ kind: "tool", space });
    expect(history(name, { ...args }, "ok", [...detail])).toMatchObject({ kind: "tool", space });
  });

  it("keeps the full report text when tool details are deferred", () => {
    expect(history("report_to_user", { text: LONG }, "ok", [], true)).toMatchObject({ kind: "tool", title: "向用户汇报", space: { tool: "report_to_user", text: LONG } });
  });

  it("is present while the call is still running", () => {
    const preview = toolPreview("report_to_user", undefined, {}, { args: { text: "进展" } }, undefined, "s", "run", "running");
    expect(toolEntryToBlock("c", { toolName: "report_to_user", preview, started: true }, "t")).toMatchObject({ space: { tool: "report_to_user", text: "进展" }, status: "running" });
  });

  it("leaves old sessions without fields and other tools without space", () => {
    expect(history("message_agents", {}, "ok")).toMatchObject({ space: { tool: "message_agents" } });
    expect(history("add_thing", { text: "x" }, "ok")).not.toHaveProperty("space");
  });
});
