import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MainAgentInbox } from "@actspace/agent";
import { BackgroundTaskRegistry } from "@actspace/background-tasks";
import { AgentScope } from "@actspace/scope";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore, type SessionHandle } from "@actspace/session-persistence";
import type { ExternalSubagentBackend } from "../external.js";
import { SubagentManager, subagentTree, type ChildLoop, type ChildLoopInput } from "../manager.js";
import { externalAgentDescription, SUBAGENT_LIMIT_REACHED } from "../messages.js";
import type { SubagentToolOutcome } from "../types.js";

// 外部子智能体（agent-subagent-runtime.md「外部子智能体」）：开真的子会话，由引擎运行器当子循环跑；并发计数、事件、后台登记和本地子智能体一样。
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

type Turn = { finish(result: { reason: "completed" | "aborted" | "failed"; finalText: string }): void };
type Backend = ExternalSubagentBackend & { unavailable?: string };
const backend = (kind: "codex" | "claude-code", label: string, toolName: string): Backend => {
  const value: Backend = { kind, label, toolName, available: async () => value.unavailable === undefined ? { ok: true as const, command: "/usr/local/bin/fake" } : { ok: false as const, reason: value.unavailable } };
  return value;
};

async function fixture(options: { limit?: number; dataRoot?: string } = {}) {
  const dataRoot = options.dataRoot ?? await mkdtemp(join(tmpdir(), "actspace-external-")); if (!options.dataRoot) roots.push(dataRoot);
  const cwd = realpathSync(dataRoot);
  const registry = createCoreCodecRegistry();
  const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime", registry }));
  const live = new Map<string, SessionHandle>();
  const root = options.dataRoot ? await store.open("root") : await store.create({ sessionId: "root", createdAt: "2026-11-04T10:00:00.000Z", cwd, lineage: null, createdWith: { profileId: "base", runtimeContractVersion: "2", manifestDigest: "manifest", plugins: [{ id: "@actspace/core", version: "2" }], codecSetDigest: registry.digest } });
  live.set("root", root);
  const rootScope = new AgentScope("main:root");
  const woken: string[] = [], refreshed: string[] = [], finished: string[] = [];
  const loops: ChildLoopInput[] = [], turns: Turn[] = [], aborted: string[] = [];
  const backgroundTasks = new BackgroundTaskRegistry({ openSession: async id => live.get(id) ?? store.open(id), wake: id => { woken.push(id); }, onError: error => { throw error; } });
  const manager = new SubagentManager({
    store, manifestDigest: "manifest", plugins: [{ id: "@actspace/core", version: "2" }],
    openSession: async id => live.get(id) ?? store.open(id),
    getOpenSession: id => live.get(id),
    acquireRun: async ({ scope }) => {
      const leaseScope = scope.child(`lease-${loops.length}`);
      return {
        scope: leaseScope,
        start: async (child, content) => {
          const messageId = `m-${Math.random().toString(16).slice(2)}`;
          // The engine runner writes the user message itself; the test stands in for it.
          await child.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId, content }, surface: null } as never);
          return { messageId };
        },
        createLoop: async input => {
          loops.push(input);
          live.set(input.session.header.sessionId, input.session);
          const loop: ChildLoop = {
            runTurn: (() => new Promise(resolve => {
              const turn: Turn = { finish: result => resolve({ agentRunId: "r", turnId: "t", steps: 1, ...result } as never) };
              turns.push(turn);
              input.signal.addEventListener("abort", () => { aborted.push(input.agentId); resolve({ agentRunId: "r", turnId: "t", steps: 1, reason: "aborted", finalText: "" } as never); }, { once: true });
            })) as never,
            abort: () => undefined,
            waitForIdle: async () => undefined,
            quiesce: () => undefined,
          };
          return loop;
        },
        finish: async outcome => { finished.push(outcome); },
        release: async () => undefined,
      };
    },
    transcriptPath: id => `/data/sessions/${id}/transcript.md`,
    refreshTranscript: async id => { refreshed.push(id); },
    models: () => ({ listUsableModels: () => [], subagentDefaultModel: () => null }),
    parentConfiguration: () => ({}),
    permissionMode: () => "default",
    isSessionRunning: () => false,
    wake: id => { woken.push(id); },
    backgroundTasks,
    onError: error => { throw error; },
    now: () => new Date("2026-11-04T10:30:00.000Z"),
    syncWaitMs: 2_000,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  const codex = backend("codex", "Codex", "agent_codex");
  const claude = backend("claude-code", "Claude Code", "agent_claude_code");
  const spawn = (target: ExternalSubagentBackend, input: { background?: boolean; signal?: AbortSignal } = {}) => manager.spawnExternal(target, {
    sessionId: "root", callId: `call-${Math.random().toString(16).slice(2)}`, scope: rootScope,
    description: "list packages", prompt: "List the packages under packages/subagent.", background: input.background ?? false, signal: input.signal ?? new AbortController().signal,
  });
  const close = async () => { await backgroundTasks.dispose(); await manager.dispose(); await root.close().catch(() => undefined); await rootScope.dispose(); await store.storage.close(); };
  return { dataRoot, cwd, store, root, manager, backgroundTasks, rootScope, woken, refreshed, finished, loops, turns, aborted, codex, claude, spawn, close };
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) throw new Error("timed out"); await new Promise(resolve => setTimeout(resolve, 5)); }
}
function idOf(outcome: SubagentToolOutcome): string { return /subagent ([0-9a-f-]{36})/i.exec(outcome.text)![1]; }
const settledCount = (root: SessionHandle, agentId: string) => subagentTree(root).agents[agentId]?.activations.filter(item => item.settle).length ?? 0;

describe("external subagents", () => {
  it("runs a Codex task in the background as a child Session, records it like any subagent and notifies the parent", async () => {
    const f = await fixture();
    const started = await f.spawn(f.codex, { background: true });
    const agentId = idOf(started), path = `/data/sessions/${agentId}/transcript.md`;
    expect(f.loops).toHaveLength(1);
    expect(f.loops[0]).toMatchObject({ role: "engine", engine: "codex", cwd: f.cwd, agentId, allowedToolNames: [] });
    expect(f.loops[0].session.header.lineage).toMatchObject({ origin: "delegation", parentSessionId: "root", parentCallId: expect.any(String) });
    expect(started.text).toBe([
      `Started Codex subagent ${agentId} (list packages) in the background.`,
      `transcript: ${path}`,
      "You will be notified when it finishes. task_stop stops it.",
    ].join("\n"));
    expect(started.ok && started.detail).toEqual([
      { label: "actspace.context.trace", value: { kind: "trace", path, description: "Subagent transcript: list packages" } },
      { label: "delegation", value: { childSessionId: agentId, agentId, kind: "codex", description: "list packages", transcriptPath: path, background: true, status: "running" } },
    ]);
    expect(subagentTree(f.root).agents[agentId]).toMatchObject({ kind: "codex", status: "running", transcriptPath: path, activations: [{ trigger: "spawn", background: true }] });
    expect(f.backgroundTasks.list("root")).toMatchObject([{ taskId: agentId, kind: "agent", agent: { transcriptPath: path, label: "codex" } }]);

    await until(() => f.turns.length === 1);
    f.turns[0].finish({ reason: "completed", finalText: "subagent, subagent-codex, subagent-claude-code" });
    await until(() => settledCount(f.root, agentId) === 1 && f.manager.runningCount("root") === 0);
    const view = subagentTree(f.root).agents[agentId];
    expect(view.status).toBe("closed");
    expect(view.activations[0].settle).toMatchObject({ status: "completed", delivery: "notified", result: "subagent, subagent-codex, subagent-claude-code", summary: `Subagent ${agentId} finished.` });
    await until(() => new MainAgentInbox(f.root).pending().length === 1 && f.woken.length > 0);
    const notice = String(new MainAgentInbox(f.root).pending()[0].content);
    expect(notice).toContain(`<transcript>${path}</transcript>`);
    expect(notice).toContain("<closing_message>\nsubagent, subagent-codex, subagent-claude-code\n</closing_message>");
    expect(f.woken).toEqual(["root"]);
    // The child has its own transcript like a local subagent.
    expect(f.refreshed).toContain(agentId);
    // One run, no continuation.
    expect(await f.manager.sendMessage({ sessionId: "root", callId: "m", agentId, message: "more" })).toEqual({ ok: false, code: "SUBAGENT_CLOSED", text: `${agentId} is an external subagent and cannot receive messages.` });
    await f.close();
  });

  it("returns a synchronous Claude Code result", async () => {
    const f = await fixture();
    const pending = f.spawn(f.claude);
    await until(() => f.turns.length === 1);
    f.turns[0].finish({ reason: "completed", finalText: "Three packages." });
    const outcome = await pending;
    const agentId = idOf(outcome);
    const path = `/data/sessions/${agentId}/transcript.md`;
    expect(f.loops[0]).toMatchObject({ role: "engine", engine: "claude-code" });
    expect(outcome.text).toBe([`Subagent ${agentId} (list packages) finished.`, `transcript: ${path}`, "", "Three packages."].join("\n"));
    expect(subagentTree(f.root).agents[agentId].activations[0].settle).toMatchObject({ status: "completed", delivery: "returned" });
    expect(new MainAgentInbox(f.root).pending()).toEqual([]);
    await f.close();
  });

  it("stops for good on task_stop and reports a failure with the engine's error line", async () => {
    const f = await fixture();
    const agentId = idOf(await f.spawn(f.codex, { background: true }));
    await until(() => f.turns.length === 1);
    expect(await f.backgroundTasks.stop("root", agentId, "Stopped by the agent.")).toMatchObject({ status: "stopped" });
    expect(settledCount(f.root, agentId)).toBe(1);
    expect(f.aborted).toEqual([agentId]);
    expect(subagentTree(f.root).agents[agentId]).toMatchObject({ status: "closed", activations: [{ settle: { status: "interrupted", delivery: "stopped", summary: `Subagent ${agentId} was stopped before it finished.` } }] });
    expect(await f.backgroundTasks.stop("root", agentId, "again")).toMatchObject({ status: "stopped" });

    const failed = idOf(await f.spawn(f.codex, { background: true }));
    await until(() => f.turns.length === 2);
    f.turns[1].finish({ reason: "failed", finalText: "" });
    await until(() => settledCount(f.root, failed) === 1);
    expect(subagentTree(f.root).agents[failed].activations[0].settle).toMatchObject({ status: "failed" });
    await until(() => new MainAgentInbox(f.root).pending().length === 1);
    expect(String(new MainAgentInbox(f.root).pending()[0].content)).toContain("<status>failed</status>");
    await f.close();
  });

  it("fails the call without recording anything when the engine is not usable", async () => {
    const f = await fixture();
    f.codex.unavailable = "本机没有找到 codex 命令";
    expect(await f.spawn(f.codex)).toEqual({ ok: false, code: "SUBAGENT_FAILED", text: "Codex could not start: 本机没有找到 codex 命令" });
    expect(subagentTree(f.root).order).toEqual([]);
    expect(f.loops).toEqual([]);
    expect(f.manager.runningCount("root")).toBe(0);
    await f.close();
  });

  it("shares the per-Session limit with local subagents", async () => {
    const f = await fixture({ limit: 1 });
    await f.spawn(f.codex, { background: true });
    expect(await f.spawn(f.claude)).toEqual({ ok: false, code: "SUBAGENT_LIMIT", text: SUBAGENT_LIMIT_REACHED });
    expect(f.loops).toHaveLength(1);
    await f.close();
  });

  it("stops the engine on shutdown and reports the run as lost after a restart", async () => {
    const first = await fixture();
    const agentId = idOf(await first.spawn(first.codex, { background: true }));
    await until(() => first.turns.length === 1);
    await first.close();
    expect(first.aborted).toEqual([agentId]);
    // Shutdown records nothing; the next start does.
    expect(subagentTree(first.root).agents[agentId].status).toBe("running");

    const second = await fixture({ dataRoot: first.dataRoot });
    await second.backgroundTasks.reconcile(second.root);
    await second.manager.recoverLost(second.root);
    expect(subagentTree(second.root).agents[agentId]).toMatchObject({ status: "closed", activations: [{ settle: { status: "lost", delivery: "lost" } }] });
    await second.close();
  });

  it("describes each tool with the engine's name", () => {
    expect(externalAgentDescription("Claude Code")).toBe("Run a task with the local Claude Code CLI as a subagent, in this workspace. It runs once and cannot receive messages. It follows this conversation's permission mode (an action that needs approval asks the user) and uses the model set for Claude Code in the roster. You get its final message and the path of its transcript. By default the call waits for the result; with background: true it returns at once, you are notified when it finishes, and task_stop stops it.");
  });
});
