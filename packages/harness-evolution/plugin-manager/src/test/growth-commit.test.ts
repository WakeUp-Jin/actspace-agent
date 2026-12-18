import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { currentHarnessCommit, readApprovedState, writeApprovedState } from "@actspace/boot";
import { headOf, readEdit, readReview, runGit, writeEdit } from "@actspace/harness-repo";
import { afterEach, expect, it, vi } from "vitest";
import { harness, cleanup } from "../../../harness-control/src/test/fixtures.js";
import { activate, readActivation } from "../activation.js";
import { restartNoticeText } from "../restart.js";
import type { PluginEditsAgents } from "../edits.js";
import { checkoutEdit, commitFiles, copyEdit, setup } from "./edits-fixture.js";
import { BASE, cleanTempDirs } from "./fixtures.js";

const faults = vi.hoisted(() => ({ sync: false, disk: false, notice: false }));
vi.mock("@actspace/boot", async importOriginal => {
  const boot = await importOriginal<typeof import("@actspace/boot")>();
  return { ...boot, writeApprovedState: async (...args: Parameters<typeof boot.writeApprovedState>) => {
    if (faults.notice && args[1].notices?.length) {
      faults.notice = false;
      throw new Error("ENOSPC notice");
    }
    if (faults.disk && args[1].approved) {
      faults.disk = false;
      throw new Error("ENOSPC approved.json");
    }
    return boot.writeApprovedState(...args);
  } };
});
vi.mock("@actspace/harness-repo", async importOriginal => {
  const repo = await importOriginal<typeof import("@actspace/harness-repo")>();
  return { ...repo, mergeEdit: (...args: Parameters<typeof repo.mergeEdit>) => faults.sync
    ? Promise.resolve({ status: "blocked" as const, failures: [{ stage: "sync" as const, message: "模拟合并同步失败", nextStep: "处理冲突后重新提交。" }] })
    : repo.mergeEdit(...args) };
});

afterEach(async () => { faults.sync = faults.disk = faults.notice = false; await cleanup(); await cleanTempDirs(); });

it.each([[false, false], [true, false], [true, true]])("publishes growth only after a successful merge and durable approval (passive=%s, createdBeforeError=%s)", async (passive, createdBeforeError) => {
  const t = await setup();
  const existing = new Set<string>();
  let attempts = 0;
  const published: { agentId: string; approvedCommit?: string; scope: string }[] = [];
  const owners = new Map<string, string>();
  const agents: PluginEditsAgents = {
    targetOf: sessionId => owners.has(sessionId) ? { kind: "agent", agentId: owners.get(sessionId)! } : { kind: "base" },
    exists: async id => existing.has(id),
    create: async input => {
      if (++attempts === 1) throw new Error("名册暂不可用");
      existing.add(input.agentId);
      published.push({ agentId: input.agentId, approvedCommit: (await readApprovedState(t.dataRoot, input.agentId)).approved?.commit, scope: input.scope });
    },
    adopt: async (sessionId, agentId) => { owners.set(sessionId, agentId); },
    remove: async id => { existing.delete(id); },
  };
  const edits = t.another({ agents, harness: { ...t.harness, running: id => id === "main" ? BASE.composition : undefined } });
  await edits.open();
  const sessionId = passive ? "engineer-growth" : "ordinary-growth";
  const { record } = await checkoutEdit(edits, { name: "grow", purpose: "先执行只读检查", sessionId });
  const file = join(record.worktree, `agents/${record.agentId}/context/system.md`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "---\nmode: append\n---\n先执行只读检查。\n");
  await commitFiles(record);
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
  const interrupted = passive ? await edits.retry(record.name) : await submit();
  expect(interrupted).toMatchObject(passive ? { outcome: "failed" } : { application: "load-failed" });
  const merged = await headOf(t.repo);
  expect(merged).not.toBe(t.initial);
  expect(await readEdit(t.dataRoot, record.name)).toMatchObject({ status: "apply-failed", statusNote: expect.stringMatching(/main 已合并.*批准选择已保存.*名册暂不可用/) });
  expect(await readReview(t.dataRoot, record.name)).toBeDefined();
  expect(existsSync(record.worktree)).toBe(true);
  // A previous create may have persisted the identity just before reporting an error.
  if (createdBeforeError) existing.add(record.agentId!);
  if (passive) await expect(edits.decide(record.name, "reject")).rejects.toThrow("生效尚未完成");
  const applied = passive ? await edits.retry(record.name) : await submit();
  expect(await headOf(t.repo)).toBe(merged);
  expect(attempts).toBe(createdBeforeError ? 1 : 2);
  expect(t.applied).toHaveLength(0);
  expect(currentHarnessCommit(t.dataRoot, record.agentId)).toBeUndefined();
  expect((await readApprovedState(t.dataRoot, record.agentId)).lastGood).toBeUndefined();
  expect(existsSync(record.worktree)).toBe(false);
  expect(applied).toMatchObject(passive ? { outcome: "approved", applied: true } : { application: "applied" });
  const approved = (await readApprovedState(t.dataRoot, record.agentId)).approved!;
  expect(published).toEqual(createdBeforeError ? [] : [{ agentId: record.agentId, approvedCommit: approved.commit, scope: passive ? "global" : "session" }]);
  expect(existing.has(record.agentId!)).toBe(true);
  expect(owners.get(sessionId)).toBe(passive ? undefined : record.agentId);
  expect((await runGit(t.repo, ["show", `${approved.commit}:agents/${record.agentId}/context/system.md`])).stdout).toContain("先执行只读检查。");
  expect((await readApprovedState(t.dataRoot)).approved).toBeUndefined();
}, 60_000);

it.each([false, true])("resumes durable approval after disk failure without another merge (restart=%s)", async restart => {
  const t = await setup({ hostReadFile: restart });
  const record = await copyEdit(t.edits, "disk");
  faults.disk = true;
  const first = await t.edits.submit(record.name, "写入失败", {});
  if (restart) {
    expect(first.application).toBe("restart-required");
    expect((await t.edits.finishPending(undefined, { ok: true })).status).toBe("apply-failed");
  } else expect(first.application).toBe("load-failed");
  const merged = await headOf(t.repo);
  expect(merged).not.toBe(t.initial);
  expect((await readApprovedState(t.dataRoot)).approved).toBeUndefined();
  const failed = (await readEdit(t.dataRoot, record.name))!;
  expect(failed).toMatchObject({ status: "apply-failed", statusNote: expect.stringMatching(/main 已合并.*尚未保存.*ENOSPC/) });
  expect(existsSync(record.worktree)).toBe(true);
  expect(await readReview(t.dataRoot, record.name)).toBeDefined();
  await t.edits.close();
  // A crash can also precede the failure-status write.
  await writeEdit(t.dataRoot, record);
  const reopened = t.another({});
  await reopened.open();
  expect((await readEdit(t.dataRoot, record.name))?.status).toBe("apply-failed");
  expect(await reopened.submit(record.name, "继续", {})).toMatchObject({ application: "applied", commit: merged });
  expect(await headOf(t.repo)).toBe(merged);
  expect((await readApprovedState(t.dataRoot)).approved?.commit).toBe(merged);
  expect(t.applied).toHaveLength(restart ? 0 : 1);
  expect(t.approvals).toHaveLength(1);
  expect(existsSync(record.worktree)).toBe(false);
  expect(await readEdit(t.dataRoot, record.name)).toBeUndefined();
  await reopened.close();
}, 60_000);

it("resumes an interrupted settings switch without starting a second edit", async () => {
  const t = await setup();
  await copyEdit(t.edits, "switch-base");
  expect((await t.edits.submit("switch-base", "加入", {})).application).toBe("applied");
  faults.disk = true;
  expect(await t.edits.setBundleEnabled("my-read", false)).toMatchObject({ application: "load-failed" });
  const head = await headOf(t.repo);
  expect(await t.edits.setBundleEnabled("my-read", false)).toMatchObject({ application: "applied", commit: head });
  expect(await headOf(t.repo)).toBe(head);
  expect((await readApprovedState(t.dataRoot)).approved?.commit).toBe(head);
  expect(t.applied).toHaveLength(2);
}, 60_000);

it.each(["next-step", "idle", "restart"] as const)("restores a real lease after the Host reloaded builtin (%s)", async effective => {
  const t = await setup();
  const h = await harness();
  const start = (launch?: Parameters<typeof h.start>[0]) => h.start(launch, { dataRoot: t.dataRoot });
  const first = await start();
  const record = await copyEdit(t.edits, "control");
  const selection = h.selection([await h.bundle("a")], [], (await headOf(t.repo, record.branch))!);
  expect((await first.applyInPlace(selection, { edit: record.name })).ok).toBe(true);
  expect(await h.services(first, ["svc.a"])).toEqual({ "svc.a": "custom.a" });
  faults.disk = true;
  const failed = await activate(t.dataRoot, { record, selection, effective, at: new Date().toISOString() },
    { kind: "新增", bundle: "a", summary: "新增", changes: [], verification: [] }, {});
  expect(failed.status).toBe("apply-failed");
  const merged = await headOf(t.repo);
  await t.edits.close();
  await first.close();
  let control = await start();
  expect(await h.services(control, ["svc.a"])).toEqual({ "svc.a": undefined });
  const reopened = t.another({ harness: control });
  await reopened.open();
  const lease = effective === "idle" ? await control.acquire("main") : undefined;
  const result = await reopened.submit(record.name, "续做", {});
  if (effective === "next-step") expect(result).toMatchObject({ application: "applied", commit: merged });
  else {
    expect(result.application).toBe(effective === "idle" ? "pending-idle" : "restart-required");
    expect(currentHarnessCommit(t.dataRoot)).toBe("builtin");
    const pending = (await readApprovedState(t.dataRoot)).pending!;
    expect(pending).toMatchObject({ edit: record.name, commit: merged });
    if (lease) {
      await reopened.close();
      const idle = t.another({ harness: control });
      await idle.open();
      await lease.release();
      await vi.waitFor(async () => expect(await readActivation(t.dataRoot, record.name)).toBeUndefined(), { timeout: 5000 });
      await idle.close();
    } else {
      await reopened.close();
      await control.close();
      control = await start({ level: "pending", selection: pending });
      const afterRestart = t.another({ harness: control });
      await afterRestart.open();
      expect(await afterRestart.finishPending(undefined, { ok: true })).toMatchObject({ status: "applied", commit: merged });
      await afterRestart.close();
    }
  }
  expect(await h.services(control, ["svc.a"])).toEqual({ "svc.a": "custom.a" });
  expect((await readApprovedState(t.dataRoot)).approved?.commit).toBe(merged);
  expect(currentHarnessCommit(t.dataRoot)).toBe(merged);
  expect(await headOf(t.repo)).toBe(merged);
  expect(await readActivation(t.dataRoot, record.name)).toBeUndefined();
  await reopened.close();
}, 60_000);

it.each(["idle", "restart"] as const)("notifies the original Session about a failed reload after merge (%s)", async effective => {
  const t = await setup();
  const record = await copyEdit(t.edits, "reload");
  const selection = { commit: (await headOf(t.repo, record.branch))!, bundles: {}, hostDigest: "", hostEntries: [] };
  await writeApprovedState(t.dataRoot, { ...await readApprovedState(t.dataRoot), pending: { ...selection, edit: record.name } });
  faults.disk = true;
  const failed = await activate(t.dataRoot, { record, selection, effective, at: new Date().toISOString() },
    { kind: "修改", bundle: "my-read", summary: "修改", changes: [], verification: [] }, {});
  expect(failed.status).toBe("apply-failed");
  await t.edits.close();
  const message = "再次加载 my-read 失败";
  let idle!: () => Promise<void>;
  const edits = t.another({ harness: { ...t.harness, running: () => BASE.composition, onIdle: work => {
    idle = () => work(async () => ({ ok: false, failure: { stage: "apply", message, nextStep: "" } }));
    return () => {};
  } } });
  await edits.open();
  const retry = await edits.submit(record.name, "续做", {});
  expect(retry.application).toBe(effective === "idle" ? "pending-idle" : "restart-required");
  if (effective === "idle") await idle();
  else expect(await edits.finishPending(undefined, { ok: false, error: new Error(message) })).toMatchObject({ status: "apply-failed" });
  const notices = (await readApprovedState(t.dataRoot)).notices;
  expect(notices).toEqual([expect.objectContaining({ sessionId: record.sessionId, edit: record.name, status: "apply-failed" })]);
  const text = restartNoticeText(notices![0]!, t.texts.get);
  expect(text).toContain(record.name);
  expect(text).toContain("main 已合并");
  expect(text).toContain(message);
  expect(text).not.toMatch(/ENOSPC|换回旧版本|已回退/);
  expect(t.delivered.count).toBe(1);
  await edits.close();
}, 60_000);

it("preserves and announces both drafts after a snapshot notice write failed", async () => {
  let path: string;
  const t = await setup({ approve: async () => {
    await writeFile(path, "first draft");
    return { approved: true };
  } });
  const record = await copyEdit(t.edits, "drafts");
  path = join(record.worktree, "notes.md");
  faults.notice = true;
  expect((await t.edits.submit(record.name, "申请", {})).application).toBe("load-failed");
  await writeFile(join(record.worktree, "notes.md"), "later draft");
  expect((await t.edits.submit(record.name, "续做", {})).application).toBe("applied");
  const notices = (await readApprovedState(t.dataRoot)).notices!;
  expect(notices).toHaveLength(1);
  const refs = restartNoticeText(notices[0]!, t.texts.get).match(/refs\/snapshots\/[a-z0-9-]+/g)!;
  expect(refs).toHaveLength(2);
  expect((await runGit(t.repo, ["show", refs[0] + ":notes.md"])).stdout).toBe("first draft");
  expect((await runGit(t.repo, ["show", refs[1] + ":notes.md"])).stdout).toBe("later draft");
  expect(existsSync(record.worktree)).toBe(false);
  expect(t.applied).toHaveLength(1);
}, 60_000);
