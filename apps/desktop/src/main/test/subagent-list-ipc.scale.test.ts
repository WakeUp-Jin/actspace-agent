import { expect, it, vi } from "vitest";
import { syntheticJournal } from "@actspace/session-journal/testing";
import { RemotePanels } from "../remote-hosts/panels";
import { foldSubagentTree } from "@actspace/shared/runtime-v2";

// 规模测试（perf-memory-conventions.md §8）：子 Agent 面板每秒轮询一次 getSubagents，
// 第二次起从归档历史读的事件数应为 0，且和会话长度无关。之前每次轮询都整份 inspectSessionEvents 再折叠（perf-backlog P3）。

const SOURCE = { ownerPluginId: "@actspace/core" } as const;

async function pollReads(count: number): Promise<{ readonly afterFirst: number; readonly items: unknown[] }> {
  const { journal, history } = syntheticJournal(count);
  journal.append({ type: "subagent/spawned", eventVersion: 1, source: SOURCE, surface: null, data: { agentId: "sa-1", kind: "local", preset: "explore", description: "Map the repo", transcriptPath: "/t/sa-1.md", callId: "call-spawn", createdAt: "2026-11-07T00:00:01.000Z" } });
  journal.append({ type: "subagent/activation", eventVersion: 1, source: SOURCE, surface: null, data: { op: "start", agentId: "sa-1", activationId: "act-1", trigger: "spawn", callId: "call-spawn", background: true, startedAt: "2026-11-07T00:00:01.000Z", model: "fixture-model" } });
  const request = vi.fn(async () => ({ panel: "subagents", sessionId: "s", tree: foldSubagentTree(journal.readEvents()), runningCount: 1 }));
  const panels = new RemotePanels({ request }, () => 0);
  const poll = () => panels.subagents({ hostId: "", sessionId: "s" });
    const items = await poll();
    const afterFirst = history.eventsRead;
    for (let tick = 0; tick < 9; tick++) await poll();
    expect(request).toHaveBeenCalledTimes(1);
    return { afterFirst: history.eventsRead - afterFirst, items };

}

it("reads no archived events on repeated polls, for 1k and 10k event sessions alike", async () => {
  const small = await pollReads(1_000);
  const large = await pollReads(10_000);
  expect(small.items).toEqual([expect.objectContaining({ agentId: "sa-1", status: "running", model: "fixture-model" })]);
  expect(large.items).toEqual(small.items);
  expect(large.afterFirst).toBe(small.afterFirst);
  expect(small.afterFirst).toBe(0);
}, 60_000);

it("preserves external child identity and status from the Host panel", async () => {
  const { journal } = syntheticJournal(10);
  journal.append({ type: "subagent/spawned", eventVersion: 1, source: SOURCE, surface: null, data: { agentId: "cx-1", kind: "codex", description: "Port parser", transcriptPath: "/t/cx-1.md", callId: "call-cx", createdAt: "2026-11-07T00:00:01.000Z" } });
  journal.append({ type: "subagent/activation", eventVersion: 1, source: SOURCE, surface: null, data: { op: "start", agentId: "cx-1", activationId: "act-1", trigger: "spawn", callId: "call-cx", background: true, startedAt: "2026-11-07T00:00:01.000Z" } });
  const facts = { model: "gpt-5.5", totalTokens: 64_900, activity: "正在执行 · pnpm test" };
  const request = vi.fn(async () => ({ panel: "subagents", sessionId: "s", tree: foldSubagentTree(journal.readEvents()), runningCount: 1,
    childFacts: { "cx-1": facts } }));
  const panels = new RemotePanels({ request }, () => 0);
  const items = await panels.subagents({ hostId: "", sessionId: "s" });
  expect(items).toEqual([expect.objectContaining({ agentId: "cx-1", kind: "codex", status: "running", ...facts })]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("sessions.panel", { sessionId: "s", panel: "subagents" }, "");
});
