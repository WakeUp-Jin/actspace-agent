import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagedContextProjection } from "@actspace/shared";
import type { SessionPanelResult } from "@actspace/shared/host-protocol";
import { foldSubagentTree, RUNTIME_FIXED_RENDERER_CHANNELS as C, type BackgroundBashTaskView } from "@actspace/shared/runtime-v2";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { RemoteDesktopAdapter } from "../remote-hosts/desktop-adapter";
import { RemotePanels, RUNNING_REFRESH_MS, remoteBackgroundTasks, remoteContextEstimate, remoteContextProjection, remoteSubagentItems, remoteSubagentTranscript, TRANSCRIPT_MIN_INTERVAL_MS } from "../remote-hosts/panels";
import { createSessionGateway } from "../session-gateway";

// 远端会话的三个右侧面板：Host 的 `sessions.panel` 转成本机面板用的视图，缓存按 Host 的变化通知重读。

vi.mock("electron", () => ({}));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const spawn = (agentId: string, description: string) => ({ type: "subagent/spawned", data: { agentId, callId: `call-${agentId}`, kind: "local", preset: "explore", description, transcriptPath: `/srv/${agentId}.md`, createdAt: "2026-12-02T10:00:00Z" } });
const start = (agentId: string) => ({ type: "subagent/activation", data: { op: "start", agentId, activationId: `act-${agentId}`, callId: `call-${agentId}`, trigger: "spawn", background: false, model: "openai/gpt", startedAt: "2026-12-02T10:00:05Z" } });
const settle = (agentId: string) => ({ type: "subagent/activation", data: { op: "settle", agentId, activationId: `act-${agentId}`, status: "completed", delivery: "returned", summary: "done", result: "找到了入口。", endedAt: "2026-12-02T10:01:00Z" } });

const tree = foldSubagentTree([spawn("a1", "查找入口"), start("a1"), spawn("a2", "整理原因"), start("a2"), settle("a2")] as never);
const subagentsPanel = (runningCount = 1): SessionPanelResult => ({ panel: "subagents", sessionId: "s1", tree, runningCount });

const task = (status: BackgroundBashTaskView["status"]): BackgroundBashTaskView => ({ taskId: "t1", callId: "c1", description: "构建", command: "pnpm build", cwd: "/srv/api", sandboxed: true, status, startedAt: 1000 });
const tasksPanel = (status: BackgroundBashTaskView["status"] = "running"): SessionPanelResult => ({ panel: "background-tasks", sessionId: "s1", tasks: [task(status)] });

const projection = (withManifest = true): ManagedContextProjection => ({
  schemaVersion: 1, identity: { sessionId: "s1", logicalAgentScopeId: "main:s1" }, basis: "current-context", contextRevision: 3, throughJournalSeq: 12, surfaceGeneration: 1,
  model: { modelKey: "openai/gpt", label: "GPT", contextWindow: 1000, autoCompactAtTokens: null },
  ...(withManifest ? { manifest: { schemaVersion: 1, estimatorVersion: "v1", comparable: true, totalEstimatedTokens: 300, buckets: { systemPrompt: 100, conversation: 200 }, entries: [
    { key: "system:main", bucket: "systemPrompt", title: "系统提示词", estimatedTokens: 100, fullTextAvailable: true, preview: "你是 Agent" },
    { key: "conversation:m1", bucket: "conversation", title: "用户消息", estimatedTokens: 200, kind: "user" },
  ] } } : {}),
  content: { system: { sections: [], modelFacts: [] }, conversation: { replaceGeneration: 0, entries: [] }, supplements: [], tools: [] },
  status: { throughJournalSeq: 12, cycle: 1, paths: [], facts: [], plugins: {} },
} as ManagedContextProjection);
const contextPanel = (value: ManagedContextProjection | null): SessionPanelResult => ({ panel: "context", sessionId: "s1", projection: value });

describe("conversion to the local panel views", () => {
  it("turns the subagent tree into list rows with the same fields as a local session", () => {
    const items = remoteSubagentItems(subagentsPanel() as never);
    expect(items.map((item) => [item.agentId, item.description, item.status])).toEqual([["a1", "查找入口", "running"], ["a2", "整理原因", "ended"]]);
    expect(items[0]).toMatchObject({ kind: "local", preset: "explore", model: "openai/gpt", transcriptPath: "/srv/a1.md" });
    expect(items[1]).toMatchObject({ result: "找到了入口。", endedAt: "2026-12-02T10:01:00Z" });
    // The tree has no live activity, token totals or messages; those row fields stay empty rather than invented.
    expect(items[0]).not.toHaveProperty("activity");
    expect(items[0]).not.toHaveProperty("totalTokens");
    expect(items[0]).not.toHaveProperty("lastMessage");
  });

  it("returns no rows for a session without subagents", () => {
    expect(remoteSubagentItems({ panel: "subagents", sessionId: "s1", tree: foldSubagentTree([]), runningCount: 0 })).toEqual([]);
  });

  it("passes background commands through unchanged", () => {
    expect(remoteBackgroundTasks(tasksPanel("completed") as never)).toEqual([task("completed")]);
    expect(remoteBackgroundTasks({ panel: "background-tasks", sessionId: "s1", tasks: [] })).toEqual([]);
  });

  it("has no context estimate until the engine published a manifest", () => {
    expect(remoteContextEstimate(null)).toBeNull();
    expect(remoteContextEstimate(projection(false))).toBeNull();
  });

  it("builds the estimate from the manifest: non-conversation entries only, every bucket present", () => {
    const estimate = remoteContextEstimate(projection())!;
    expect(estimate).toMatchObject({ totalEstimatedTokens: 300, contextWindow: 1000, percentUsed: 30, requestId: null, throughJournalSeq: 12 });
    expect(estimate.buckets).toEqual({ systemPrompt: 100, tools: 0, rules: 0, skills: 0, summarizedConversation: 0, conversation: 200 });
    expect(estimate.entries.map((entry) => entry.key)).toEqual(["system:main"]);
  });

  it("drops the full-text flag because Host entry text cannot be read from here", () => {
    const stripped = remoteContextProjection(projection())!;
    expect(stripped.manifest!.entries.every((entry) => entry.fullTextAvailable === undefined)).toBe(true);
    expect(stripped.manifest!.entries[0].preview).toBe("你是 Agent");
    expect(remoteContextProjection(null)).toBeNull();
  });

  it("projects a child session page into transcript events, and nothing without a window", () => {
    expect(remoteSubagentTranscript({ snapshot: {}, projection: {} } as never)).toEqual([]);
  });
});

function panels(answers: Record<string, () => unknown>, now = { value: 1_000_000 }) {
  const call = vi.fn(async (_hostId: string, method: string, params: Record<string, unknown>) => {
    const key = method === "sessions.panel" ? String(params.panel) : method;
    if (!answers[key]) throw new Error(`unexpected ${key}`);
    return answers[key]();
  });
  return { panels: new RemotePanels({ call }, () => now.value), call, now };
}
const ref = { hostId: "devbox", sessionId: "s1" };

describe("RemotePanels", () => {
  it("asks the Host once and serves the same content until a change is reported", async () => {
    const { panels: held, call } = panels({ "background-tasks": () => tasksPanel("completed") });
    await held.backgroundTasks(ref); await held.backgroundTasks(ref); await held.backgroundTasks(ref);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("devbox", "sessions.panel", { sessionId: "s1", panel: "background-tasks" });
    held.invalidate(ref);
    await held.backgroundTasks(ref);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("merges concurrent reads into one Host call", async () => {
    const { panels: held, call } = panels({ subagents: () => subagentsPanel(0) });
    await Promise.all([held.subagents(ref), held.subagents(ref)]);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("re-reads content that changed while the read was in flight", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const call = vi.fn(async () => { await gate; return subagentsPanel(0); });
    const held = new RemotePanels({ call }, () => 1);
    const first = held.subagents(ref);
    held.invalidate(ref);
    release();
    await first; await held.subagents(ref);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("keeps only a slow fallback for running content, never faster than 1 second", async () => {
    expect(RUNNING_REFRESH_MS).toBeGreaterThanOrEqual(1000);
    const now = { value: 1_000_000 };
    const { panels: held, call } = panels({ "background-tasks": () => tasksPanel("running"), subagents: () => subagentsPanel(0) }, now);
    await held.backgroundTasks(ref); await held.subagents(ref);
    now.value += RUNNING_REFRESH_MS - 1;
    await held.backgroundTasks(ref); await held.subagents(ref);
    expect(call).toHaveBeenCalledTimes(2);
    now.value += 1;
    await held.backgroundTasks(ref); await held.subagents(ref);
    // Only the content that still has something running is read again; settled content waits for a change.
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("does not let a change in one session reread another", async () => {
    const { panels: held, call } = panels({ "background-tasks": () => tasksPanel("completed") });
    await held.backgroundTasks(ref); await held.backgroundTasks({ hostId: "devbox", sessionId: "s2" });
    held.invalidate({ hostId: "devbox", sessionId: "s2" });
    await held.backgroundTasks(ref);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("forgets a Host's content when it goes away", async () => {
    const { panels: held, call } = panels({ "background-tasks": () => tasksPanel("completed") });
    await held.backgroundTasks(ref);
    held.forgetHost("devbox");
    await held.backgroundTasks(ref);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("rejects an answer for another panel and propagates Host failures", async () => {
    const { panels: held } = panels({ "background-tasks": () => subagentsPanel() });
    await expect(held.backgroundTasks(ref)).rejects.toThrow("another panel");
    await expect(panels({}).panels.subagents(ref)).rejects.toThrow("unexpected");
  });

  it("reads a child transcript at most once per second", async () => {
    const now = { value: 5_000 };
    const { panels: held, call } = panels({ "sessions.page": () => ({ kind: "session-observation", snapshot: { sessionId: "child", tools: [], messages: [], lineage: {} }, window: { events: [] } }) }, now);
    expect(await held.transcript("devbox", "child")).toEqual([]);
    await held.transcript("devbox", "child");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("devbox", "sessions.page", { sessionId: "child" });
    now.value += TRANSCRIPT_MIN_INTERVAL_MS;
    await held.transcript("devbox", "child");
    expect(call).toHaveBeenCalledTimes(2);
  });

  describe("context panel", () => {
    const describeInput = (sessionId: string) => ({ sessionId, consumerId: "c1" });
    const remoteKey = encodeSessionLocator(ref);

    it("shows an empty panel while the session has no projection yet", async () => {
      const { panels: held } = panels({ context: () => contextPanel(null) });
      const view = await held.describeContext(describeInput(remoteKey)) as { sessionId: string; current: { status: string; totalEstimatedTokens: number }; stats: unknown; history: { status: string } };
      expect(view).toMatchObject({ sessionId: remoteKey, current: { status: "unavailable", totalEstimatedTokens: 0 }, stats: null, history: { status: "unavailable" } });
    });

    it("describes a published projection with the same view the local panel uses", async () => {
      const { panels: held } = panels({ context: () => contextPanel(projection()) });
      const view = await held.describeContext(describeInput(remoteKey)) as { current: { status: string; totalEstimatedTokens: number; entries: { key: string; fullTextAvailable?: boolean }[] }; model: { label: string } | null; stats: unknown };
      expect(view.current).toMatchObject({ status: "ready", totalEstimatedTokens: 300 });
      expect(view.current.entries.map((entry) => entry.key).sort()).toEqual(["conversation:m1", "system:main"]);
      expect(view.current.entries.some((entry) => entry.fullTextAvailable)).toBe(false);
      expect(view.model?.label).toBe("GPT");
      expect(view.stats).toBeNull();
    });

    it("answers notModified with the version token and releases without a read", async () => {
      const { panels: held, call } = panels({ context: () => contextPanel(projection()) });
      const view = await held.describeContext(describeInput(remoteKey)) as { versionToken: string };
      await expect(held.describeContext({ ...describeInput(remoteKey), versionToken: view.versionToken })).resolves.toMatchObject({ notModified: true });
      await expect(held.describeContext({ sessionId: remoteKey, consumerId: "c1", release: true })).resolves.toBeNull();
      expect(call).toHaveBeenCalledTimes(1);
    });

    it("refuses full entry text, which only the Host engine holds", async () => {
      const { panels: held } = panels({ context: () => contextPanel(projection()) });
      const view = await held.describeContext(describeInput(remoteKey)) as { current: { entries: unknown[] }; entriesPage?: { revision: string } };
      await expect(held.readContextEntry({ sessionId: remoteKey, revision: view.entriesPage!.revision, key: "system:main" })).rejects.toThrow("unavailable");
    });
  });
});

async function adapter(answers: Record<string, () => unknown>) {
  const root = await mkdtemp(join(tmpdir(), "remote-panels-"));
  roots.push(root);
  const call = vi.fn(async (_hostId: string, method: string, params: Record<string, unknown>) => {
    const key = method === "sessions.panel" ? String(params.panel) : method;
    if (!answers[key]) throw new Error(`unexpected ${key}`);
    return answers[key]();
  });
  let emit: (hostId: string, envelope: unknown) => void = () => undefined;
  const hosts = { list: () => [{ id: "devbox", hostId: "devbox", name: "devbox", state: "connected", endpoint: { kind: "wss", url: "wss://devbox" } }], call, subscribe: () => () => undefined, subscribeEvents: (listener: typeof emit) => { emit = listener; return () => undefined; } };
  const value = new RemoteDesktopAdapter(hosts as never, () => undefined, root);
  return { adapter: value, call, emit: (envelope: Record<string, unknown>) => emit("devbox", { epoch: "e", subscriptionId: "sub", cursor: ++cursor, value: envelope }) };
}
let cursor = 0;

describe("remote adapter routing", () => {
  const sessionId = encodeSessionLocator(ref);

  it("answers the three panel channels from the Host and rereads after the Host reports a change", async () => {
    const { adapter: value, call, emit } = await adapter({ subagents: () => subagentsPanel(0), "background-tasks": () => tasksPanel("completed"), context: () => contextPanel(null) });
    const items = await value.handle(C.getSubagents, { sessionId }, ref) as { agentId: string }[];
    expect(items.map((item) => item.agentId)).toEqual(["a1", "a2"]);
    expect(await value.handle(C.listBackgroundTasks, { sessionId }, ref)).toEqual([task("completed")]);
    expect(await value.handle(C.describeContextPanel, { sessionId, consumerId: "c" }, ref)).toMatchObject({ current: { status: "unavailable" } });
    await value.handle(C.getSubagents, { sessionId }, ref);
    expect(call).toHaveBeenCalledTimes(3);
    emit({ kind: "projection", update: { sessionId: "s1", event: {} } });
    await value.handle(C.getSubagents, { sessionId }, ref);
    emit({ kind: "tasks", snapshot: { sessionId: "s1", runs: [] } });
    await value.handle(C.listBackgroundTasks, { sessionId }, ref);
    emit({ kind: "session-changed", sessionId: "s1" });
    await value.handle(C.describeContextPanel, { sessionId, consumerId: "c" }, ref);
    expect(call).toHaveBeenCalledTimes(6);
    value.dispose();
  });

  it("keeps actions that need the local runtime unavailable for remote sessions", async () => {
    const { adapter: value, call } = await adapter({});
    for (const channel of [C.interruptSubagent, C.stopBackgroundTask, C.readBackgroundTaskOutput, C.revealSubagentRecord]) await expect(value.handle(channel, { sessionId }, ref)).rejects.toThrow("unavailable for remote sessions");
    expect(call).not.toHaveBeenCalled();
    value.dispose();
  });

  it("reads a child session's transcript from the Host by its raw id", async () => {
    const { adapter: value, call } = await adapter({ "sessions.page": () => ({ kind: "session-observation", snapshot: { sessionId: "child", tools: [], messages: [], lineage: {} }, window: { events: [] } }) });
    await expect(value.handle(C.getSubAgentTranscript, { transcriptRef: { kind: "subagent_transcript", sessionId, agentRunId: "", runId: "child" } }, ref)).resolves.toEqual([]);
    expect(call).toHaveBeenCalledWith("devbox", "sessions.page", { sessionId: "child" });
    value.dispose();
  });

  it("gateway routes the subagent transcript by the session in its reference, local ones stay local", async () => {
    const { adapter: value } = await adapter({ "sessions.page": () => ({ kind: "session-observation", snapshot: { sessionId: "child", tools: [], messages: [], lineage: {} }, window: { events: [] } }) });
    const gateway = createSessionGateway(value);
    const next = vi.fn(async () => ["local"]);
    const ref1 = { kind: "subagent_transcript", sessionId, agentRunId: "", runId: "child" };
    await expect(gateway({ channel: C.getSubAgentTranscript, input: { transcriptRef: ref1 }, event: {} as never }, next)).resolves.toEqual([]);
    expect(next).not.toHaveBeenCalled();
    await expect(gateway({ channel: C.getSubAgentTranscript, input: { transcriptRef: { ...ref1, sessionId: "local-session" } }, event: {} as never }, next)).resolves.toEqual(["local"]);
    value.dispose();
  });
});
