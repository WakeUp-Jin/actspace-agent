import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readApprovedState } from "@actspace/boot";
import { readEdit, runGit } from "@actspace/harness-repo";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginEditsAgents } from "../edits.js";
import { setup } from "./edits-fixture.js";
import { BASE, cleanTempDirs } from "./fixtures.js";

const faults = vi.hoisted(() => ({ sync: false }));
vi.mock("@actspace/harness-repo", async importOriginal => {
  const repo = await importOriginal<typeof import("@actspace/harness-repo")>();
  return { ...repo, mergeEdit: (...args: Parameters<typeof repo.mergeEdit>) => faults.sync
    ? Promise.resolve({ status: "blocked" as const, failures: [{ stage: "sync" as const, message: "模拟合并同步失败", nextStep: "处理冲突后重新提交。" }] })
    : repo.mergeEdit(...args) };
});

afterEach(async () => { faults.sync = false; await cleanTempDirs(); });

it.each([false, true])("publishes growth only after a successful merge and durable approval (passive=%s)", async passive => {
  const t = await setup();
  const existing = new Set<string>();
  const published: { agentId: string; approvedCommit?: string; scope: string }[] = [];
  const owners = new Map<string, string>();
  const agents: PluginEditsAgents = {
    targetOf: sessionId => owners.has(sessionId) ? { kind: "agent", agentId: owners.get(sessionId)! } : { kind: "base" },
    exists: async id => existing.has(id),
    create: async input => {
      existing.add(input.agentId);
      published.push({ agentId: input.agentId, approvedCommit: (await readApprovedState(t.dataRoot, input.agentId)).approved?.commit, scope: input.scope });
    },
    adopt: async (sessionId, agentId) => { owners.set(sessionId, agentId); },
    remove: async id => { existing.delete(id); },
  };
  const edits = t.another({ agents, harness: { ...t.harness, running: id => id === "main" ? BASE.composition : undefined } });
  await edits.open();
  const sessionId = passive ? "engineer-growth" : "ordinary-growth";
  const { record } = await edits.start({ name: "grow", purpose: "先执行只读检查", sessionId });
  const file = join(record.worktree, `agents/${record.agentId}/context/system.md`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "---\nmode: append\n---\n先执行只读检查。\n");
  const submit = async () => {
    if (!passive) return edits.submit("grow", "追加检查", {}, {}, { sessionId });
    const pending = new Promise<void>(resolve => {
      const stop = edits.subscribe(change => { if (change.name === record.name && change.status === "pending-review") { stop(); resolve(); } });
    });
    await edits.submit("grow", "追加检查", {}, { reason: "需要只读检查", evidence: [{ text: "历史里遗漏检查", sessionId: "source" }] }, { sessionId });
    await pending;
    return edits.decide(record.name, "approve", undefined, "检查助手");
  };

  faults.sync = true;
  const failed = await submit();
  expect(failed).toMatchObject(passive ? { outcome: "failed" } : { application: "conflict" });
  expect(await readEdit(t.dataRoot, record.name)).toMatchObject({ status: passive ? "apply-failed" : "editing", failure: { stage: "sync", message: "模拟合并同步失败" } });
  // `create` publishes the roster's `added` event, which drives both growth cards and the Keep action.
  expect(published).toEqual([]);
  expect(existing.size).toBe(0);
  expect(owners.size).toBe(0);
  expect((await readApprovedState(t.dataRoot, record.agentId)).approved).toBeUndefined();

  faults.sync = false;
  const applied = passive ? await edits.retry(record.name) : await submit();
  expect(applied).toMatchObject(passive ? { outcome: "approved", applied: true } : { application: "applied" });
  const approved = (await readApprovedState(t.dataRoot, record.agentId)).approved!;
  expect(published).toEqual([{ agentId: record.agentId, approvedCommit: approved.commit, scope: passive ? "global" : "session" }]);
  expect(existing.has(record.agentId!)).toBe(true);
  expect(owners.get(sessionId)).toBe(passive ? undefined : record.agentId);
  expect((await runGit(t.repo, ["show", `${approved.commit}:agents/${record.agentId}/context/system.md`])).stdout).toContain("先执行只读检查。");
  expect((await readApprovedState(t.dataRoot)).approved).toBeUndefined();
}, 60_000);
