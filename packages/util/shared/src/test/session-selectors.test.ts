import { describe, expect, it } from "vitest";
import type { AgentToolPreview, SessionEvent, ToolExecutionResult } from "../session";
import { createMessageBlocks, normalizeSessionEvents } from "../session-selectors";

function toolResultEvent(payload: ToolExecutionResult): SessionEvent<ToolExecutionResult> {
  return {
    id: `evt-${payload.uiPreview?.kind ?? "tool"}`,
    sessionId: "session-delete",
    agentRunId: "turn-delete",
    type: "tool_result",
    timestamp: "2026-06-02T12:00:00.000Z",
    schemaVersion: 2,
    payload,
  };
}

function contextCompactionEvent(payload: Record<string, unknown>): SessionEvent<Record<string, unknown>> {
  return {
    id: `evt-${String(payload.status ?? "legacy")}`,
    sessionId: "session-compact",
    agentRunId: "turn-compact",
    type: "context_compaction",
    timestamp: "2026-06-02T00:00:00.000Z",
    schemaVersion: 2,
    payload,
  };
}

function agentToolResultEvent(uiPreview: AgentToolPreview): SessionEvent<ToolExecutionResult> {
  return {
    id: "evt_agent_result",
    sessionId: "session-1",
    agentRunId: "turn-1",
    type: "tool_result",
    timestamp: "2026-06-02T10:00:00.000Z",
    schemaVersion: 2,
    payload: {
      toolCallId: "toolu-agent-1",
      toolName: "agent",
      ok: uiPreview.status === "completed",
      summary: uiPreview.displayText,
      modelOutput: uiPreview.summary ?? "",
      uiPreview,
    },
  };
}

describe("session selectors", () => {
  it("uses only validated computer-use fields on restored tool results, including failures", () => {
    const computerUse = { action: "type", delivery: "sent", code: "capture_failed" } as const;
    const result = toolResultEvent({
      toolCallId: "call", toolName: "computer_use", ok: false, summary: "private", modelOutput: "private",
      uiPreview: { kind: "generic", title: "private", content: "private", computerUse, artifacts: [{ type: "image", name: "private" }] },
    });
    const [row] = createMessageBlocks([result]);
    expect(row).toMatchObject({ kind: "tool", toolName: "computer_use", status: "failed", title: "操控电脑", content: "", computerUse });
    expect(row).not.toHaveProperty("artifacts");
    expect(JSON.stringify(row)).not.toContain("private");
    for (const uiPreview of [undefined, { kind: "generic", title: "private", content: "private", computerUse: { ...computerUse, text: "private" } }]) {
      const [block] = createMessageBlocks([{ ...result, payload: { ...result.payload, uiPreview, rawOutput: "private" } }]);
      expect(block).toMatchObject({ title: "操控电脑", status: "failed", content: "" });
      expect(block).not.toHaveProperty("computerUse");
      expect(JSON.stringify(block)).not.toContain("private");
    }
  });

  it("restores only the latest Todo snapshot for an AgentRun", () => {
    const base = {
      sessionId: "session-todo",
      agentRunId: "run-todo",
      type: "tool_result" as const,
      timestamp: "2026-08-08T10:00:00.000Z",
      schemaVersion: 2 as const,
    };
    const todo = (id: string, revision: number, status: "pending" | "completed"): SessionEvent => ({
      ...base,
      id,
      payload: {
        toolCallId: `call-${revision}`,
        toolName: "todo_write",
        ok: true,
        summary: "Updated todos",
        uiPreview: {
          kind: "todo",
          todos: [{
            id: "todo-1",
            content: "Implement Todo tools",
            status,
            createdAt: "2026-08-08T09:00:00.000Z",
            updatedAt: "2026-08-08T09:30:00.000Z",
          }],
          totalCount: 1,
          completedCount: status === "completed" ? 1 : 0,
          revision,
          displayText: status === "completed" ? "1 of 1 To-dos Completed" : "0 of 1 To-dos Completed",
        },
      },
    });

    expect(createMessageBlocks([todo("todo-old", 1, "pending"), todo("todo-new", 2, "completed")])).toEqual([{
      kind: "todo",
      id: "todo-new",
      renderKey: "turn:run-todo:todo",
      runId: "run-todo",
      todos: [expect.objectContaining({ id: "todo-1", status: "completed" })],
      totalCount: 1,
      completedCount: 1,
      revision: 2,
      displayText: "1 of 1 To-dos Completed",
      status: "completed",
      isError: false,
      createdAt: base.timestamp,
    }]);
  });

  it("maps a completed workspace preparation event to a worktree block", () => {
    const blocks = createMessageBlocks([{
      id: "prep-1",
      sessionId: "session-1",
      agentRunId: "turn-1",
      type: "workspace_preparation",
      timestamp: "2026-07-29T00:00:00.000Z",
      schemaVersion: 2,
      payload: {
        kind: "worktree",
        status: "completed",
        sourceWorkspaceRoot: "/work/source",
        workspaceRoot: "/work/worktree",
        baseBranch: "main",
        branch: "actspace/92803054",
        baseCommit: "a1b2c3d4",
        durationMs: 240,
        environmentSetup: "none",
      },
    }]);

    expect(blocks).toEqual([{
      kind: "workspace_preparation",
      id: "prep-1",
      renderKey: "turn:turn-1:workspace-preparation:0",
      runId: "turn-1",
      status: "completed",
      sourceWorkspaceRoot: "/work/source",
      workspaceRoot: "/work/worktree",
      baseBranch: "main",
      branch: "actspace/92803054",
      baseCommit: "a1b2c3d4",
      durationMs: 240,
      environmentSetup: "none",
      createdAt: "2026-07-29T00:00:00.000Z",
    }]);
  });

  it("ignores malformed workspace preparation events", () => {
    expect(createMessageBlocks([{
      id: "prep-bad",
      sessionId: "session-1",
      agentRunId: "turn-1",
      type: "workspace_preparation",
      timestamp: "2026-07-29T00:00:00.000Z",
      schemaVersion: 2,
      payload: { kind: "worktree", status: "completed" },
    }])).toEqual([]);
  });

  it("accepts only SessionEvent V2 records", () => {
    const v2 = toolResultEvent({
      toolCallId: "tool-v2",
      toolName: "read_file",
      ok: true,
      summary: "ok",
    });
    const v1 = { ...v2, id: "evt-v1", schemaVersion: 1 };

    expect(normalizeSessionEvents([v1, v2])).toEqual([v2]);
  });

  it("restores generated image artifacts from a completed tool preview", () => {
    const image = {
      type: "image" as const,
      name: "generated-01.png",
      path: "/tmp/session/artifacts/generated-01.png",
      mimeType: "image/png",
    };
    const [block] = createMessageBlocks([toolResultEvent({
      toolCallId: "toolu-image-1",
      toolName: "generate_image",
      ok: true,
      summary: "Generated 1 image",
      uiPreview: {
        kind: "image_generation",
        status: "completed",
        promptPreview: "A serene koi pond",
        requestedCount: 1,
        generatedCount: 1,
        model: "gpt-image-2",
        size: "1024x1024",
        displayText: "Generated 1 image",
        images: [image],
      },
      artifacts: [image],
    })]);

    expect(block).toMatchObject({
      kind: "image_generation",
      status: "completed",
      requestedCount: 1,
      generatedCount: 1,
      images: [image],
    });
  });

  it("replays file result previews for list-style tools", () => {
    const [glob, list] = createMessageBlocks([
      toolResultEvent({
        toolCallId: "toolu-glob-1",
        toolName: "glob",
        ok: true,
        summary: "Glob **/*.md",
        uiPreview: {
          kind: "glob",
          pattern: "**/*.md",
          scope: ".",
          displayText: "Glob **/*.md",
          resultPreview: ["README.md", "docs/ARCHITECTURE.md"],
        },
      }),
      toolResultEvent({
        toolCallId: "toolu-list-1",
        toolName: "directory_list",
        ok: true,
        summary: "Listed . (2 entries)",
        uiPreview: {
          kind: "directory_list",
          path: ".",
          entryCount: 2,
          displayText: "Listed . (2 entries)",
          resultPreview: ["README.md", "src"],
        },
      }),
    ]);

    expect(glob).toMatchObject({ resultPreview: ["README.md", "docs/ARCHITECTURE.md"] });
    expect(list).toMatchObject({ resultPreview: ["README.md", "src"] });
  });

  it("restores write output paths for the turn artifact shelf", () => {
    const [block] = createMessageBlocks([toolResultEvent({
      toolCallId: "toolu-write-1",
      toolName: "write_file",
      ok: true,
      summary: "Write report.md",
      uiPreview: {
        kind: "write",
        filePath: "report.md",
        outputPath: "/workspace/docs/report.md",
        outputRelativePath: "docs/report.md",
        additions: 4,
        deletions: 0,
        diff: "",
        collapsedLines: 0,
        status: "completed",
      },
    })]);

    expect(block).toMatchObject({
      kind: "write_diff",
      filePath: "report.md",
      outputPath: "/workspace/docs/report.md",
      outputRelativePath: "docs/report.md",
      status: "completed",
    });
  });

  it("derives turn-scoped render keys independently from persisted event ids", () => {
    const timestamp = "2026-07-17T07:00:00.000Z";
    const blocks = createMessageBlocks([
      {
        id: "evt-random-user",
        sessionId: "session-render-key",
        agentRunId: "turn-render-key",
        type: "user_message",
        timestamp,
        schemaVersion: 2,
        payload: { content: "Prompt" },
      },
      {
        id: "evt-random-thinking",
        sessionId: "session-render-key",
        agentRunId: "turn-render-key",
        type: "thinking",
        timestamp,
        schemaVersion: 2,
        payload: { content: "Reasoning" },
      },
      {
        id: "evt-random-assistant",
        sessionId: "session-render-key",
        agentRunId: "turn-render-key",
        type: "assistant_message",
        timestamp,
        schemaVersion: 2,
        payload: {
          content: "Reply",
          stopReason: "stop",
          model: "test-model",
          provider: "test-provider",
        },
      },
    ]);

    expect(blocks.map((block) => block.renderKey)).toEqual([
      "turn:turn-render-key:user:0",
      "turn:turn-render-key:thinking:0",
      "turn:turn-render-key:assistant:0",
    ]);
  });

  it("hides signature-only thinking state while keeping readable thinking visible", () => {
    const base = {
      sessionId: "session-thinking",
      agentRunId: "turn-thinking",
      timestamp: "2026-07-28T04:10:00.000Z",
      schemaVersion: 2 as const,
      type: "thinking" as const,
    };
    const blocks = createMessageBlocks([
      {
        ...base,
        id: "thinking-signature-only",
        payload: {
          content: "",
          signature: "openai-responses-reasoning:{\"id\":\"rs_1\",\"type\":\"reasoning\"}",
          api: "openai-responses",
          model: "gpt-5.6-sol",
          provider: "openrouter",
        },
      },
      {
        ...base,
        id: "thinking-readable",
        payload: { content: "I should inspect the workspace." },
      },
    ]);

    expect(blocks).toEqual([
      {
        kind: "thinking",
        id: "thinking-readable",
        renderKey: "turn:turn-thinking:thinking:0",
        runId: "turn-thinking",
        title: "思考过程",
        content: "I should inspect the workspace.",
        createdAt: "2026-07-28T04:10:00.000Z",
        collapsedByDefault: true,
      },
    ]);
  });

  it("hides thinking whose content is only zero-width characters", () => {
    const blocks = createMessageBlocks([
      {
        id: "thinking-zwsp",
        sessionId: "session-thinking",
        agentRunId: "turn-thinking",
        timestamp: "2026-07-28T04:10:00.000Z",
        schemaVersion: 2 as const,
        type: "thinking" as const,
        payload: { content: "\u200B \u2060\uFEFF" },
      },
    ]);
    expect(blocks).toEqual([]);
  });

  it("attaches the full turn usage to the final visible assistant reply", () => {
    const base = {
      sessionId: "session-usage",
      agentRunId: "turn-usage",
      timestamp: "2026-07-25T12:00:00.000Z",
      schemaVersion: 2 as const,
    };
    const blocks = createMessageBlocks([
      {
        ...base,
        id: "assistant-intermediate",
        type: "assistant_message",
        payload: { content: "I will inspect the files.", stopReason: "toolUse", model: "model-a", provider: "provider-a" },
      },
      {
        ...base,
        id: "usage-usd",
        type: "llm_usage",
        payload: {
          llmCallId: "call-1",
          attempt: 1,
          durationMs: 10,
          provider: "provider-a",
          model: "model-a",
          promptTokens: 100,
          completionTokens: 20,
          totalTokens: 120,
          cost: { input: 0.05, output: 0.05, cacheRead: 0, cacheWrite: 0, total: 0.1, currency: "USD" },
        },
      },
      {
        ...base,
        id: "assistant-final",
        type: "assistant_message",
        payload: { content: "Done.", stopReason: "stop", model: "model-a", provider: "provider-a" },
      },
      {
        ...base,
        id: "usage-cny",
        type: "llm_usage",
        payload: {
          llmCallId: "call-2",
          attempt: 1,
          durationMs: 10,
          provider: "provider-a",
          model: "model-a",
          promptTokens: 150,
          completionTokens: 30,
          totalTokens: 180,
          cost: { input: 3.6, output: 3.6, cacheRead: 0, cacheWrite: 0, total: 7.2, currency: "CNY" },
        },
      },
    ]);

    expect(blocks).toHaveLength(2);
    expect(blocks[0]).not.toHaveProperty("usage");
    expect(blocks[0]).toMatchObject({ kind: "assistant", stopReason: "toolUse" });
    expect(blocks[1]).toMatchObject({
      kind: "assistant",
      id: "assistant-final",
      stopReason: "stop",
      usage: {
        totalTokens: 300,
        costUsd: 1.1,
      },
    });
  });

  it("folds token buckets, routes, and cost basis into the turn usage", () => {
    const base = { sessionId: "session-usage", agentRunId: "turn-usage", timestamp: "2026-10-15T12:00:00.000Z", schemaVersion: 2 as const };
    const usage = (id: string, payload: Record<string, unknown>) => ({
      ...base,
      id,
      type: "llm_usage" as const,
      payload: { llmCallId: id, attempt: 1, durationMs: 0, provider: "deepseek", model: "deepseek-flash", promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, currency: "USD" }, ...payload },
    });
    const [estimated] = createMessageBlocks([
      usage("u1", { promptTokens: 100, completionTokens: 20, cacheHitTokens: 300, cacheMissTokens: 10, reasoningTokens: 5, totalTokens: 430, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01, currency: "USD" }, costBasis: "estimated" }),
      usage("u2", { provider: "default", model: "default", promptTokens: 50, completionTokens: 10, totalTokens: 60, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.02, currency: "USD" }, costBasis: "priced" }),
      { ...base, id: "final", type: "assistant_message", payload: { content: "Done.", stopReason: "stop", model: "deepseek-flash", provider: "deepseek" } },
    ]);
    expect(estimated).toMatchObject({
      usage: { totalTokens: 490, inputTokens: 150, cacheReadTokens: 300, cacheWriteTokens: 10, outputTokens: 30, reasoningTokens: 5, routes: ["deepseek/deepseek-flash"], unpricedRequestCount: 0, costEstimated: true },
    });
    expect((estimated as { usage: { costUsd: number } }).usage.costUsd).toBeCloseTo(0.03);

    const [partial] = createMessageBlocks([
      usage("u1", { promptTokens: 100, totalTokens: 100, costBasis: "unavailable" }),
      { ...base, id: "final", type: "assistant_message", payload: { content: "Done.", stopReason: "stop", model: "m", provider: "p" } },
    ]);
    expect(partial).toMatchObject({ usage: { totalTokens: 100, costUsd: 0, unpricedRequestCount: 1, costEstimated: false } });
  });

  it("stamps every block with its event's runId, and sourceSeq only when the event has one", () => {
    const base = { sessionId: "session-identity", agentRunId: "run-identity", timestamp: "2026-10-06T00:00:00.000Z", schemaVersion: 2 as const };
    const blocks = createMessageBlocks([
      { ...base, id: "user-1", type: "user_message", sourceSeq: 7, payload: { content: "question" } },
      { ...base, id: "assistant-1", type: "assistant_message", payload: { content: "answer" } },
      { ...base, id: "stopped-1", type: "agent_run_aborted", sourceSeq: 9, payload: { reason: "user" } },
    ]);
    expect(blocks.map((block) => [block.id, block.runId, block.sourceSeq])).toEqual([
      ["user-1", "run-identity", 7],
      ["assistant-1", "run-identity", undefined],
      ["stopped-1", "run-identity", 9],
    ]);
    expect("sourceSeq" in blocks[1]).toBe(false);
  });

  it("restores an aborted turn as a persisted 已停止 status", () => {
    const blocks = createMessageBlocks([{
      id: "evt-aborted",
      sessionId: "session-aborted",
      agentRunId: "turn-aborted",
      type: "agent_run_aborted",
      timestamp: "2026-07-17T07:00:00.000Z",
      schemaVersion: 2,
      payload: { reason: "user" },
    }]);

    expect(blocks).toEqual([{
      kind: "status",
      id: "evt-aborted",
      renderKey: "turn:turn-aborted:status:0",
      runId: "turn-aborted",
      content: "已停止",
      createdAt: "2026-07-17T07:00:00.000Z",
      tone: "muted",
    }]);
  });

  it("restores a step-limit notice as a muted status, not an error", () => {
    const blocks = createMessageBlocks([{
      id: "evt-limit",
      sessionId: "session-limit",
      agentRunId: "turn-limit",
      type: "agent_run_notice",
      timestamp: "2026-10-31T07:00:00.000Z",
      schemaVersion: 2,
      payload: { message: "本轮达到 1000 步上限，已停止。发送「继续」可以接着做。" },
    }]);

    expect(blocks).toEqual([expect.objectContaining({ kind: "status", content: "本轮达到 1000 步上限，已停止。发送「继续」可以接着做。", tone: "muted" })]);
  });

  it("restores a completed delete_file result as a delete message block", () => {
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "delete_file",
        toolCallId: "tool-delete-1",
        ok: true,
        summary: "Deleted notes.md",
        modelOutput: "File deleted: notes.md",
        uiPreview: {
          kind: "delete",
          filePath: "notes.md",
          outputPath: "/workspace/notes.md",
          outputRelativePath: "notes.md",
          displayText: "Deleted notes.md",
          status: "completed",
        },
      }),
    ]);

    expect(blocks).toEqual([
      {
        kind: "delete",
        id: "evt-delete",
        renderKey: "turn:turn-delete:tool:tool-delete-1",
        runId: "turn-delete",
        filePath: "notes.md",
        outputPath: "/workspace/notes.md",
        outputRelativePath: "notes.md",
        displayText: "Deleted notes.md",
        status: "completed",
        isError: false,
        approvalRequestId: undefined,
        createdAt: "2026-06-02T12:00:00.000Z",
      },
    ]);
  });

  it("restores a deep_search result as a deep_search message block, moving every field", () => {
    const uiPreview = {
      kind: "deep_search" as const, question: "COP30 outcomes", displayText: "Deep Search COP30 outcomes", stats: "2 searches · 1 source",
      queries: ["a", "b"], sources: [{ title: "T", url: "https://t.example/", site: "T" }], failedPages: [{ url: "https://x.example/", code: "http_404" }],
    };
    const [completed] = createMessageBlocks([toolResultEvent({ toolName: "deep_search", toolCallId: "tool-ds-1", ok: true, summary: "2 searches · 1 source", modelOutput: "", uiPreview })]);
    expect(completed).toMatchObject({ ...uiPreview, id: "evt-deep_search", status: "completed", runId: "turn-delete" });
    const [failed] = createMessageBlocks([toolResultEvent({ toolName: "deep_search", toolCallId: "tool-ds-2", ok: false, summary: "x", modelOutput: "", uiPreview: { kind: "deep_search", question: "q", displayText: "Deep Search q", errorText: "余额不足" } })]);
    expect(failed).toMatchObject({ kind: "deep_search", status: "failed", errorText: "余额不足" });
  });

  it("keeps a read preview's document on the restored block, and adds nothing without one", () => {
    const document = { name: "季度报告.pdf", stats: "2 pages", warning: "第 2 页识别不完整，内容已截断。" };
    const [withDocument] = createMessageBlocks([toolResultEvent({ toolName: "read_document", toolCallId: "tool-doc-1", ok: true, summary: "季度报告.pdf · 2 pages", modelOutput: "", uiPreview: { kind: "read", filePath: "", displayText: "季度报告.pdf · 2 pages", resultPreview: ["hello"], document } })]);
    expect(withDocument).toMatchObject({ kind: "read", filePath: "", document, resultPreview: ["hello"], status: "completed" });
    const [plain] = createMessageBlocks([toolResultEvent({ toolName: "read_file", toolCallId: "tool-read-1", ok: true, summary: "Read a.ts", modelOutput: "", uiPreview: { kind: "read", filePath: "a.ts", displayText: "Read a.ts" } })]);
    expect(plain).toMatchObject({ kind: "read", filePath: "a.ts" });
    expect(plain).not.toHaveProperty("document");
  });

  it("restores a completed present result as a present message block", () => {
    const files = [{ path: "report.docx", outputPath: "/workspace/report.docx", outputRelativePath: "report.docx", description: "Quarterly report" }];
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "present",
        toolCallId: "tool-present-1",
        ok: true,
        summary: "Presented 1 file",
        modelOutput: "Presented report.docx",
        uiPreview: { kind: "present", files, displayText: "Presented 1 file", status: "completed" },
      }),
    ]);

    expect(blocks).toMatchObject([
      { kind: "present", id: "evt-present", runId: "turn-delete", files, displayText: "Presented 1 file", status: "completed", isError: false },
    ]);
  });

  it("restores failed and denied delete_file results without guessing from tool name", () => {
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "delete_file",
        toolCallId: "tool-delete-failed",
        ok: false,
        summary: "Delete missing.md failed",
        modelOutput: "File not found: missing.md",
        uiPreview: {
          kind: "delete",
          filePath: "missing.md",
          displayText: "Delete missing.md failed",
          status: "failed",
        },
      }),
      toolResultEvent({
        toolName: "delete_file",
        toolCallId: "tool-delete-denied",
        ok: false,
        summary: "Denied delete notes.md",
        modelOutput: "User denied tool: delete_file",
        uiPreview: {
          kind: "delete",
          filePath: "notes.md",
          displayText: "Denied delete notes.md",
          status: "denied",
        },
      }),
    ]);

    expect(blocks.map((block) => block.kind)).toEqual(["delete", "delete"]);
    expect(blocks.map((block) => block.status)).toEqual(["failed", "denied"]);
    expect(blocks.map((block) => block.displayText)).toEqual([
      "Delete missing.md failed",
      "Denied delete notes.md",
    ]);
  });

  it("preserves write_file streaming content when restoring preview blocks", () => {
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "write_file",
        toolCallId: "tool-write-running",
        ok: true,
        summary: "Write notes.md",
        modelOutput: "",
        uiPreview: {
          kind: "write",
          filePath: "notes.md",
          additions: 0,
          deletions: 0,
          diff: "",
          collapsedLines: 0,
          streamingContent: "# Notes\n\nDraft",
        },
      }),
    ]);

    expect(blocks).toEqual([
      expect.objectContaining({
        kind: "write_diff",
        filePath: "notes.md",
        additions: 0,
        deletions: 0,
        diff: "",
        collapsedLines: 0,
        streamingContent: "# Notes\n\nDraft",
      }),
    ]);
  });

  it("maps legacy context_compaction payloads as completed blocks", () => {
    const blocks = createMessageBlocks([
      contextCompactionEvent({
        triggerTokens: 1200,
        thresholdTokens: 1000,
        beforeCount: 10,
        afterCount: 4,
        summaryChars: 240,
        historyRefPath: "/sessions/s1/session.jsonl",
      }),
    ]);

    expect(blocks).toEqual([
      expect.objectContaining({ kind: "context_compaction", status: "completed", removedCount: 6 }),
    ]);
  });

  it("carries duration, trigger and token counts into completed compaction blocks", () => {
    const [block] = createMessageBlocks([
      contextCompactionEvent({
        triggerTokens: 0,
        thresholdTokens: 0,
        beforeCount: 30,
        afterCount: 1,
        summaryChars: 0,
        historyRefPath: "journal.jsonl",
        removedCount: 29,
        durationMs: 12_400,
        summary: "目标：改游标分页",
        compactionId: "c1",
        trigger: "auto",
        beforeTokens: 182_000,
        afterTokens: 9_100,
        beforeEstimated: true,
      }),
    ]);

    expect(block).toEqual({
      kind: "context_compaction",
      id: "evt-legacy",
      status: "completed",
      removedCount: 29,
      durationMs: 12_400,
      compactionId: "c1",
      trigger: "auto",
      beforeTokens: 182_000,
      afterTokens: 9_100,
      beforeEstimated: true,
      createdAt: expect.any(String),
      runId: "turn-compact",
      renderKey: "turn:turn-compact:context-compaction:0",
    });
  });

  it("drops skipped compaction payloads from the message flow", () => {
    const blocks = createMessageBlocks([
      contextCompactionEvent({
        triggerTokens: 120,
        thresholdTokens: 1000,
        beforeCount: 1,
        afterCount: 1,
        summaryChars: 0,
        historyRefPath: "/sessions/s1/session.jsonl",
        status: "skipped",
        removedCount: 0,
      }),
    ]);

    expect(blocks).toEqual([]);
  });

  it("restores a completed Agent tool block from tool_result uiPreview", () => {
    const preview: AgentToolPreview = {
      kind: "agent",
      description: "Explore tool rendering",
      status: "completed",
      subagentType: "explore",
      displayText: "Explore tool rendering",
      summary: "Found the renderer path and the shared selector.",
      transcriptRef: {
        kind: "subagent_transcript",
        sessionId: "session-1",
        agentRunId: "turn-1",
        runId: "run-1",
      },
      stats: {
        durationMs: 4100,
        toolCallCount: 3,
        exploredFileCount: 2,
        totalTokens: 1200,
      },
    };

    expect(createMessageBlocks([agentToolResultEvent(preview)])).toEqual([
      {
        kind: "agent",
        id: "evt_agent_result",
        renderKey: "turn:turn-1:tool:toolu-agent-1",
        runId: "turn-1",
        description: "Explore tool rendering",
        status: "completed",
        subagentType: "explore",
        displayText: "Explore tool rendering",
        summary: "Found the renderer path and the shared selector.",
        transcriptRef: preview.transcriptRef,
        stats: preview.stats,
        recentEvents: undefined,
        error: undefined,
        display: undefined,
        createdAt: "2026-06-02T10:00:00.000Z",
      },
    ]);
  });

  it("restores backgrounded bash results with task fields", () => {
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "bash",
        toolCallId: "tool-bash-bg",
        ok: true,
        summary: "Bash command",
        modelOutput: "status: backgrounded",
        uiPreview: {
          kind: "bash",
          status: "running",
          title: "Bash command (background)",
          command: "pnpm dev",
          backgroundTaskId: "bash_abc123",
          background: true,
          outputFilePath: "/tmp/tool-output/s1/x-bash.txt",
          sandboxed: true,
        },
      }),
    ]);

    expect(blocks[0]).toMatchObject({
      kind: "bash",
      status: "running",
      backgroundTaskId: "bash_abc123",
      background: true,
      outputFilePath: "/tmp/tool-output/s1/x-bash.txt",
      sandboxed: true,
    });
  });

  it("restores a denied Bash result as not executed", () => {
    const blocks = createMessageBlocks([
      toolResultEvent({
        toolName: "bash",
        toolCallId: "tool-bash-denied",
        ok: false,
        summary: "Bash command denied",
        modelOutput: "Permission denied before execution for tool bash",
        uiPreview: {
          kind: "bash",
          status: "denied",
          title: "Bash command denied",
          command: "rm -rf .",
          notExecuted: true,
        },
      }),
    ]);

    expect(blocks[0]).toMatchObject({
      kind: "bash",
      status: "denied",
      notExecuted: true,
    });
  });

  it("hides task_notification user messages from the conversation entirely", () => {
    const blocks = createMessageBlocks([
      {
        id: "evt-notify",
        sessionId: "session-1",
        agentRunId: "turn-1",
        type: "user_message",
        timestamp: "2026-07-03T12:00:00.000Z",
        schemaVersion: 2,
        payload: {
          content: [
            "<task_notification>",
            "<task_id>bash_abc123</task_id>",
            "<status>completed</status>",
            "<exit_code>0</exit_code>",
            '<summary>Background command "bash scripts/slow-log.sh" completed (exit code 0)</summary>',
            "</task_notification>",
          ].join("\n"),
          source: "task_notification",
        },
      },
      {
        id: "evt-user",
        sessionId: "session-1",
        agentRunId: "turn-1",
        type: "user_message",
        timestamp: "2026-07-03T12:00:01.000Z",
        schemaVersion: 2,
        payload: { content: "看看进度" },
      },
    ]);

    // 注入消息不渲染；普通用户消息不受影响
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "user", content: "看看进度" });
  });

  it("renders subagent notices and agent messages like task notices, never as user bubbles", () => {
    const notice = (id: string, source: string, content: string, backgroundNotice?: { taskId: string; taskKind: "subagent" | "agent_message"; title: string; status: string }) => ({
      id, sessionId: "session-1", agentRunId: "turn-2", type: "user_message" as const, timestamp: "2026-11-04T12:00:00.000Z", schemaVersion: 2 as const,
      payload: { content, source, ...(backgroundNotice ? { backgroundNotice } : {}) },
    });
    const blocks = createMessageBlocks([
      notice("evt-done", "subagent_notification", "<subagent_notification>\n<agent_id>child-1</agent_id>\n</subagent_notification>", { taskId: "child-1", taskKind: "subagent", title: "复核提交顺序", status: "completed" }),
      notice("evt-message", "agent_message", '<agent_message from="child-1" relation="child">\n只改一处\n</agent_message>', { taskId: "child-1", taskKind: "agent_message", title: "复核提交顺序", status: "message" }),
      // 回合进行中领取的（没有开启唤醒的那一条）不渲染。
      notice("evt-mid-turn", "agent_message", '<agent_message from="child-1" relation="child">\n进度\n</agent_message>'),
    ]);
    expect(blocks).toMatchObject([
      { kind: "background_notice", taskId: "child-1", taskKind: "subagent", title: "复核提交顺序", status: "completed" },
      { kind: "background_notice", taskId: "child-1", taskKind: "agent_message", status: "message" },
    ]);
    expect(blocks).toHaveLength(2);
  });

  it("carries file references and quoted replies onto user blocks only when present", () => {
    const excerpt = { annotationId: "ann", assistantMessageId: "v2-1", selectedText: "x", startOffset: 0, endOffset: 1, prefixContext: "", suffixContext: "" };
    const blocks = createMessageBlocks([
      { id: "evt-plain", sessionId: "session-1", agentRunId: "turn-1", type: "user_message", timestamp: "2026-07-03T12:00:00.000Z", schemaVersion: 2, payload: { content: "plain" } },
      { id: "evt-refs", sessionId: "session-1", agentRunId: "turn-2", type: "user_message", timestamp: "2026-07-03T12:00:01.000Z", schemaVersion: 2, payload: {
        content: "with refs",
        fileReferences: [{ relativePath: "src/a.ts", displayName: "a.ts" }],
        responseAnnotations: [excerpt],
      } },
    ]);
    expect(blocks[0]).not.toHaveProperty("fileReferences");
    expect(blocks[0]).not.toHaveProperty("responseAnnotations");
    expect(blocks[1]).toMatchObject({ kind: "user", content: "with refs", fileReferences: [{ relativePath: "src/a.ts", displayName: "a.ts" }], responseAnnotations: [excerpt] });
  });

  it("restores a running Agent tool block with recent transcript summaries", () => {
    const preview: AgentToolPreview = {
      kind: "agent",
      description: "Inspect runtime",
      status: "running",
      subagentType: "explore",
      displayText: "Inspect runtime",
      recentEvents: [
        {
          id: "evt_subagent_tool",
          type: "tool_call",
          title: "Read",
          summary: "Read packages/core/agent-loop/src/loop.ts",
          timestamp: "2026-06-02T10:01:00.000Z",
        },
      ],
    };

    const [block] = createMessageBlocks([agentToolResultEvent(preview)]);

    expect(block).toMatchObject({
      kind: "agent",
      description: "Inspect runtime",
      status: "running",
      recentEvents: preview.recentEvents,
    });
  });

});
