import { describe, expect, it, vi } from "vitest";
import type { SessionPanelResult } from "@actspace/shared/host-protocol";
import { foldSubagentTree, type BackgroundBashTaskView } from "@actspace/shared/runtime-v2";
import { RemotePanels, RUNNING_REFRESH_MS, remoteBackgroundTasks, remoteSubagentItems, remoteSubagentTranscript, TRANSCRIPT_MIN_INTERVAL_MS } from "../remote-hosts/panels";
const spawn = (agentId: string, description: string) => ({ type: "subagent/spawned", data: { agentId, callId: `call-${agentId}`, kind: "local", preset: "explore", description, transcriptPath: `/srv/${agentId}.md`, createdAt: "2026-12-02T10:00:00Z" } });
const start = (agentId: string) => ({ type: "subagent/activation", data: { op: "start", agentId, activationId: `act-${agentId}`, callId: `call-${agentId}`, trigger: "spawn", background: false, model: "openai/gpt", startedAt: "2026-12-02T10:00:05Z" } });
const settle = (agentId: string) => ({ type: "subagent/activation", data: { op: "settle", agentId, activationId: `act-${agentId}`, status: "completed", delivery: "returned", summary: "done", result: "找到了入口。", endedAt: "2026-12-02T10:01:00Z" } });

const tree = foldSubagentTree([spawn("a1", "查找入口"), start("a1"), spawn("a2", "整理原因"), start("a2"), settle("a2")] as never);
const subagentsPanel = (runningCount = 1): SessionPanelResult => ({ panel: "subagents", sessionId: "s1", tree, runningCount });

const task = (status: BackgroundBashTaskView["status"]): BackgroundBashTaskView => ({ taskId: "t1", callId: "c1", description: "构建", command: "pnpm build", cwd: "/srv/api", sandboxed: true, status, startedAt: 1000 });
const tasksPanel = (status: BackgroundBashTaskView["status"] = "running"): SessionPanelResult => ({ panel: "background-tasks", sessionId: "s1", tasks: [task(status)] });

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
  return { panels: new RemotePanels({ request: (method, params, host) => call(host, method, params) }, () => now.value), call, now };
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
    const held = new RemotePanels({ request: (method, params, host) => call(host, method, params) }, () => 1);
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

  it("discards completed and pending panels for just the rewritten session", async () => {
    const old = Promise.withResolvers(), fresh = Promise.withResolvers();
    const request = vi.fn().mockResolvedValueOnce(tasksPanel("completed")).mockResolvedValueOnce(tasksPanel("completed"))
      .mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const held = new RemotePanels({ request });
    const other = { ...ref, sessionId: "s2" };
    await held.backgroundTasks(other);
    await held.backgroundTasks(ref);
    const before = held.subagents(ref);
    held.forgetSession(ref);
    const after = held.backgroundTasks(ref);
    old.resolve(subagentsPanel());
    await expect(before).rejects.toThrow("历史已变更");
    const shared = held.backgroundTasks(ref);
    fresh.resolve(tasksPanel("running"));
    for (const result of await Promise.all([after, shared])) expect(result[0].status).toBe("running");
    expect((await held.backgroundTasks(other))[0].status).toBe("completed");
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("keeps the newest child transcript when concurrent reads finish out of order", async () => {
    const page = (historyGeneration, throughJournalSeq) => ({
      sessionId: "child", snapshot: { historyGeneration, throughJournalSeq, messages: [], tools: [] },
      window: { fromSeq: 0, beforeSeq: null, events: [] },
    });
    const old = Promise.withResolvers(), earlier = Promise.withResolvers();
    const request = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(page(2, 32));
    const held = new RemotePanels({ request }, () => 0);
    const read = () => held.transcript("devbox", "child");
    const first = read(), second = read(), latest = await read();
    old.resolve(page(1, 44));
    await expect(first).rejects.toThrow("历史已变更");
    earlier.resolve(page(2, 19));
    expect(await second).toBe(latest);
    expect(await read()).toBe(latest);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects a child transcript that crosses a rewrite while paging", async () => {
    const page = (fromSeq, throughJournalSeq, historyGeneration) => ({
      sessionId: "child", snapshot: { historyGeneration, messages: [], tools: [] }, deferredToolCalls: [],
      window: { fromSeq, throughJournalSeq, beforeSeq: fromSeq || null, events: [{ seq: fromSeq }] },
    });
    const request = vi.fn().mockResolvedValueOnce(page(45, 136, 1)).mockResolvedValueOnce(page(0, 44, 2));
    await expect(new RemotePanels({ request }).transcript("devbox", "child")).rejects.toThrow("历史已变更");
  });

  it("drops old panel and transcript replies after forgetHost without removing the new read", async () => {
    const old = Promise.withResolvers(), next = Promise.withResolvers(), transcript = Promise.withResolvers();
    const request = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(transcript.promise).mockReturnValueOnce(next.promise);
    const held = new RemotePanels({ request });
    const first = held.backgroundTasks(ref), child = held.transcript(ref.hostId, "child");
    held.forgetHost(ref.hostId);
    const fresh = held.backgroundTasks(ref);
    old.resolve(tasksPanel("completed"));
    await expect(first).rejects.toThrow("服务已断开");
    transcript.resolve({ snapshot: { historyGeneration: 0 }, window: { events: [], fromSeq: 0, beforeSeq: null } });
    await expect(child).rejects.toThrow("服务已断开");
    const shared = held.backgroundTasks(ref);
    next.resolve(tasksPanel("running"));
    for (const result of await Promise.all([fresh, shared])) expect(result[0].status).toBe("running");
    expect(request).toHaveBeenCalledTimes(3);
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

  it("rejects a premature history end on either the latest or an older page", async () => {
    const page = (fromSeq, beforeSeq, throughJournalSeq) => ({
      sessionId: "child", deferredToolCalls: [], snapshot: { historyGeneration: 0, messages: [], tools: [] },
      window: { fromSeq, beforeSeq, throughJournalSeq, events: [{ seq: fromSeq }] },
    });
    for (const pages of [[page(2, null, 4)], [page(5, 5, 9), page(2, null, 4)], [page(5, 4, 9)]]) {
      const request = vi.fn(async () => pages.shift());
      await expect(new RemotePanels({ request }).transcript("devbox", "child")).rejects.toThrow("分页不完整");
      expect(pages).toHaveLength(0);
    }
  });

  it("reads a child transcript at most once per second", async () => {
    const now = { value: 5_000 };
    const { panels: held, call } = panels({ "sessions.page": () => ({ kind: "session-observation", snapshot: { sessionId: "child", historyGeneration: 0, tools: [], messages: [], lineage: {} }, window: { events: [], fromSeq: 0, beforeSeq: null } }) }, now);
    expect(await held.transcript("devbox", "child")).toEqual([]);
    await held.transcript("devbox", "child");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("devbox", "sessions.page", { sessionId: "child" });
    now.value += TRANSCRIPT_MIN_INTERVAL_MS;
    await held.transcript("devbox", "child");
    expect(call).toHaveBeenCalledTimes(2);
  });

});
