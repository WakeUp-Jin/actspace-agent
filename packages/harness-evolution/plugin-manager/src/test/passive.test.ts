import { afterEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { readApprovedState } from "@actspace/boot";
import { evolutionHistory, history, readEdit, readReview, runGit, writeEdit } from "@actspace/harness-repo";
import type { EvaluationEnvironment, EvaluationOutcome, EvaluationReport, HarnessEvaluationService } from "@actspace/shared";
import type { PluginEdits, PluginEditChange, PluginEditsHarness } from "../edits.js";
import { copyEdit, setup, touchEdit } from "./edits-fixture.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);

const EVIDENCE = [{ text: "读文件总是读到旧内容", sessionId: "s-9" }];
const IDLE = { kernelEntries: new Set(["filesystem-read"]), contextSourceEntries: new Set<string>(), selfEntries: new Set<string>() };
const ENV_OK: EvaluationEnvironment = { available: true, checks: [{ id: "docker", ok: true, required: true }] };

function report(current: number, candidate: number): EvaluationReport {
  const score = (mean: number) => ({ meanScore: mean, correctTrials: Math.round(mean * 10), totalTrials: 10 });
  return {
    schemaVersion: 1, generatedAt: "2026-12-02T00:00:00.000Z", datasets: ["terminal-bench"], model: "m", place: "local", trialsPerTask: 2, taskCount: 5, taskWeight: 0.2,
    current: score(current), candidate: score(candidate), delta: candidate - current,
    tasks: [{ task: "t1", trials: 2, current: { meanScore: current, correctTrials: 1 }, candidate: { meanScore: candidate, correctTrials: 0 } }],
    currentFromBaseline: false, resultDir: "/tmp/eval/result",
  };
}
const PASSED: EvaluationOutcome = { status: "passed", report: report(0.5, 0.6) };
const WORSE: EvaluationOutcome = { status: "worse", report: report(0.6, 0.3) };

/** A fake `harness.evaluation`: `outcome` is what `evaluate` answers (or a function that decides), and every call is recorded. */
function fakeEvaluation(outcome: EvaluationOutcome | ((request: Parameters<HarnessEvaluationService["evaluate"]>[0]) => Promise<EvaluationOutcome>), environment: EvaluationEnvironment = ENV_OK) {
  const calls = { evaluate: [] as Parameters<HarnessEvaluationService["evaluate"]>[0][], adopt: [] as Parameters<HarnessEvaluationService["adoptBaseline"]>[0][] };
  const service: HarnessEvaluationService = {
    evaluate: async request => { calls.evaluate.push(request); return typeof outcome === "function" ? outcome(request) : outcome; },
    checkEnvironment: async () => environment,
    adoptBaseline: async input => { calls.adopt.push(input); },
  };
  const evaluation = {
    service: () => service,
    versions: async ({ editName }: { editName: string }) => ({
      current: { key: "main@1", selectionFile: `/sel/${editName}/current.json`, artifactRoot: "/artifacts" },
      candidate: { key: "main@2", selectionFile: `/sel/${editName}/candidate.json`, artifactRoot: "/artifacts" },
    }),
  };
  return { evaluation, calls };
}

/** Resolves when `name` reaches `status` (the subscription fires on every status change). */
function reaches(edits: PluginEdits, name: string, status: PluginEditChange["status"]): Promise<void> {
  return new Promise(resolve => {
    const stop = edits.subscribe(change => { if (change.name === name && change.status === status) { stop(); resolve(); } });
  });
}

/** The passive edit `name` after its front half: submitted by the engineer Session and evaluated. */
async function evaluated(t: Awaited<ReturnType<typeof setup>>, edits: PluginEdits, name: string, status: PluginEditChange["status"] = "pending-review") {
  await copyEdit(edits, name, "engineer-1");
  const done = reaches(edits, name, status);
  const submitted = await edits.submit(name, `改 ${name}`, {}, { reason: "读文件不对", evidence: EVIDENCE });
  await done;
  return submitted;
}

it("an active edit does not touch the passive flow: it still asks, builds, applies and merges in one call", async () => {
  const t = await setup();
  await copyEdit(t.edits, "active-edit");
  expect((await readEdit(t.dataRoot, "active-edit"))?.trigger).toBeUndefined();
  expect(await t.edits.submit("active-edit", "active", {})).toMatchObject({ application: "applied" });
  expect(t.approvals).toHaveLength(1);
  expect((await history(t.dataRoot, "all")).commits[0]?.fields?.trigger).toBe("用户要求");
}, 60_000);

it("a passive edit records the trigger, returns evaluating at once and goes to review when the evaluation passes", async () => {
  const { evaluation, calls } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  const changes: PluginEditChange[] = [];
  t.edits.subscribe(change => changes.push(change));
  const record = await copyEdit(t.edits, "passive-edit", "engineer-1");
  expect(record.trigger).toEqual({ kind: "passive", runId: "run-1" });

  const done = reaches(t.edits, "passive-edit", "pending-review");
  const submitted = await t.edits.submit("passive-edit", "改读文件", {}, { reason: "读文件不对", evidence: EVIDENCE });
  expect(submitted).toMatchObject({ application: "evaluating", purpose: "读文件时多给一行提示" });
  expect(t.approvals).toHaveLength(0);
  expect((await readEdit(t.dataRoot, "passive-edit"))?.status).toBe("evaluating");
  await done;

  expect(calls.evaluate).toEqual([expect.objectContaining({ editName: "passive-edit", hostPlugins: [], current: expect.objectContaining({ key: "main@1" }), candidate: expect.objectContaining({ key: "main@2" }) })]);
  const stored = await readReview(t.dataRoot, "passive-edit");
  expect(stored?.review).toMatchObject({ reason: "读文件不对", evidence: EVIDENCE, evaluation: { status: "passed" } });
  expect(await t.edits.evolutionEdits()).toEqual([expect.objectContaining({ id: "passive-edit", status: "pending-review", runId: "run-1", reason: "读文件不对" })]);
  expect(existsSync(record.worktree)).toBe(true);

  // Approve: re-sync, re-check, rebuild, apply, merge; the candidate's evaluation becomes the baseline.
  expect(await t.edits.decide("passive-edit", "approve")).toEqual({ outcome: "approved", effective: "next-step", applied: true });
  expect(await readEdit(t.dataRoot, "passive-edit")).toBeUndefined();
  expect(existsSync(record.worktree)).toBe(false);
  expect(calls.adopt).toEqual([{ editName: "passive-edit", version: "main@1" }]);
  const latest = (await history(t.dataRoot, "all")).commits[0];
  expect(latest?.fields).toMatchObject({ trigger: "Harness 工程师", summary: "改读文件", verification: expect.arrayContaining(["评估通过"]) });
  expect((await readApprovedState(t.dataRoot)).approved?.commit).toBe(latest?.commit);
  expect(t.approvals).toHaveLength(0);
  expect(changes.filter(change => change.name === "passive-edit").map(change => change.status)).toEqual(["editing", "evaluating", "pending-review", "removed"]);
  expect(t.errors).toEqual([]);
}, 60_000);

it("a passive submit needs a reason and evidence, and an edit that waits for the user cannot be submitted again", async () => {
  const { evaluation } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  await copyEdit(t.edits, "passive-edit", "engineer-1");
  await expect(t.edits.submit("passive-edit", "x", {})).rejects.toThrow(/reason/);
  await expect(t.edits.submit("passive-edit", "x", {}, { reason: "r" })).rejects.toThrow(/evidence/);
  await evaluated(t, t.edits, "second-edit");
  await expect(t.edits.submit("second-edit", "x", {}, { reason: "r", evidence: EVIDENCE })).rejects.toThrow(/不能提交/);
  await expect(t.edits.discard("second-edit", "不要了")).rejects.toThrow(/不能放弃/);
}, 60_000);

it("a worse evaluation sends the edit back to editing and delivers the report to the engineer Session", async () => {
  const { evaluation } = fakeEvaluation(WORSE);
  const t = await setup({ evaluation });
  const submitted = await evaluated(t, t.edits, "worse-edit", "editing");
  expect(submitted.application).toBe("evaluating");
  // The report is queued and delivered right after the status changes.
  await vi.waitFor(() => expect(t.delivered.count).toBe(1));
  const record = await readEdit(t.dataRoot, "worse-edit");
  expect(record).toMatchObject({ status: "editing", statusNote: expect.stringContaining("评估变差") });
  expect((await readApprovedState(t.dataRoot)).notices).toEqual([expect.objectContaining({ edit: "worse-edit", sessionId: "engineer-1", status: "evaluation-worse", template: expect.objectContaining({ id: "message/plugin-edit/evaluation-worse", variables: expect.objectContaining({ report: expect.stringContaining("/tmp/eval/result") }) }) })]);
  expect(await t.edits.evolutionEdits()).toEqual([]);
  // The engineer can change the code and submit again.
  const { evaluation: next } = fakeEvaluation(PASSED);
  const again = t.another({ evaluation: next });
  await again.open();
  const done = reaches(again, "worse-edit", "pending-review");
  expect(await again.submit("worse-edit", "再改一次", {}, { reason: "读文件不对", evidence: EVIDENCE })).toMatchObject({ application: "evaluating" });
  await done;
  await again.close();
}, 60_000);

it("without an evaluation service, or with Host plugins in the change, the edit goes to review as not-evaluated or unsupported", async () => {
  const t = await setup();
  await evaluated(t, t.edits, "no-service");
  expect((await readReview(t.dataRoot, "no-service"))?.review.evaluation).toMatchObject({ status: "not-evaluated", reason: "environment" });

  const missing = fakeEvaluation(PASSED, { available: false, checks: [{ id: "docker", ok: false, required: true, detail: "没有 docker" }] });
  const noDocker = t.another({ evaluation: missing.evaluation });
  await noDocker.open();
  await copyEdit(noDocker, "no-docker", "engineer-2");
  const done = reaches(noDocker, "no-docker", "pending-review");
  await noDocker.submit("no-docker", "x", {}, { reason: "r", evidence: EVIDENCE });
  await done;
  expect((await readReview(t.dataRoot, "no-docker"))?.review.evaluation).toMatchObject({ status: "not-evaluated", message: expect.stringContaining("docker") });
  expect(missing.calls.evaluate).toHaveLength(0);
  await noDocker.close();

  // The read-file plugin is a Host entry here: the change touches a Host plugin, which the container cannot run.
  const host = await setup({ hostReadFile: true, evaluation: fakeEvaluation(PASSED).evaluation });
  await evaluated(host, host.edits, "host-edit");
  expect((await readReview(host.dataRoot, "host-edit"))?.review).toMatchObject({ hostPlugins: ["filesystem-read"], evaluation: { status: "unsupported" } });
}, 90_000);

it("approving when main moved and the edit conflicts expires it; abandoning archives it without a reason", async () => {
  const { evaluation } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  await evaluated(t, t.edits, "passive-edit");
  // Another edit adds the same bundle first and reaches main.
  await copyEdit(t.edits, "other-edit");
  expect(await t.edits.submit("other-edit", "other", {})).toMatchObject({ application: "applied" });

  const result = await t.edits.decide("passive-edit", "approve");
  expect(result).toMatchObject({ outcome: "expired", message: expect.stringContaining("冲突") });
  const record = await readEdit(t.dataRoot, "passive-edit");
  expect(record).toMatchObject({ status: "expired", statusNote: expect.stringContaining("冲突") });
  expect((await runGit(record!.worktree, ["status", "--porcelain"])).stdout.trim()).toBe("");
  expect(await t.edits.evolutionEdits()).toEqual([expect.objectContaining({ status: "expired", statusNote: expect.stringContaining("冲突") })]);

  await t.edits.abandon("passive-edit");
  expect(await readEdit(t.dataRoot, "passive-edit")).toBeUndefined();
  expect((await evolutionHistory(t.dataRoot)).find(entry => entry.id.startsWith("refs/archive/passive-edit-"))).toMatchObject({ result: "abandoned", source: { kind: "harness-engineer" } });
}, 90_000);

it("approving while the waiting slot is taken queues the edit, which then continues once the earlier one has applied", async () => {
  const { evaluation, calls } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  // The `my-read` bundle reaches main first, so later edits only change lines inside it.
  const idle = t.another({ timing: IDLE });
  await idle.open();
  await copyEdit(idle, "base-edit");
  expect(await idle.submit("base-edit", "base", {})).toMatchObject({ application: "applied" });

  let busy = false;
  let work: ((apply: PluginEditsHarness["applyInPlace"]) => Promise<void>) | undefined;
  const harness: PluginEditsHarness = { ...t.harness, users: () => (busy ? 1 : 0), onIdle: (fn, deferred) => (busy ? (work = fn, () => { work = undefined; }) : t.harness.onIdle(fn, deferred)) };
  const edits = t.another({ timing: IDLE, harness, evaluation });
  await edits.open();

  await touchEdit(edits, "passive-top", "engineer-1", "top");
  const reviewed = reaches(edits, "passive-top", "pending-review");
  await edits.submit("passive-top", "加在开头", {}, { reason: "r", evidence: EVIDENCE });
  await reviewed;

  busy = true;
  await touchEdit(edits, "active-end", "session-1", "end");
  expect(await edits.submit("active-end", "加在末尾", {})).toMatchObject({ application: "pending-idle" });
  expect((await readApprovedState(t.dataRoot)).pending?.edit).toBe("active-end");

  expect(await edits.decide("passive-top", "approve")).toEqual({ outcome: "approved", effective: "idle", applied: false });
  expect((await readEdit(t.dataRoot, "passive-top"))?.status).toBe("approved-queued");

  // The earlier edit applies; the queued one takes the slot by itself and waits for idle in turn.
  const waiting = reaches(edits, "passive-top", "pending-idle");
  await work!(harness.applyInPlace);
  await waiting;
  expect(await readEdit(t.dataRoot, "active-end")).toBeUndefined();
  expect((await readApprovedState(t.dataRoot)).pending?.edit).toBe("passive-top");
  const removed = reaches(edits, "passive-top", "removed");
  busy = false;
  await work!(harness.applyInPlace);
  await removed;
  expect(await readEdit(t.dataRoot, "passive-top")).toBeUndefined();
  const state = await readApprovedState(t.dataRoot);
  expect(state.pending).toBeUndefined();
  const commits = (await history(t.dataRoot, "all")).commits;
  expect(commits.slice(0, 2).map(commit => commit.fields?.trigger)).toEqual(["Harness 工程师", "用户要求"]);
  expect(state.approved?.commit).toBe(commits[0]?.commit);
  expect(calls.adopt).toEqual([expect.objectContaining({ editName: "passive-top" })]);
  expect(t.errors).toEqual([]);
  await edits.close();
}, 120_000);

it("rejecting archives the worktree content with the user's reason, removes the worktree and shows in the history", async () => {
  const { evaluation } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  await evaluated(t, t.edits, "reject-edit");
  const record = (await readEdit(t.dataRoot, "reject-edit"))!;
  const changes: PluginEditChange[] = [];
  t.edits.subscribe(change => changes.push(change));

  expect(await t.edits.decide("reject-edit", "reject", "这个改法不要")).toEqual({ outcome: "rejected" });
  expect(await readEdit(t.dataRoot, "reject-edit")).toBeUndefined();
  expect(existsSync(record.worktree)).toBe(false);
  expect(await readReview(t.dataRoot, "reject-edit")).toBeUndefined();
  expect(changes).toEqual([{ name: "reject-edit", status: "removed", passive: true }]);

  const archived = (await history(t.dataRoot, "all")).archived.find(item => item.name === "reject-edit")!;
  expect(archived.detail).toMatchObject({ trigger: "Harness 工程师", result: "已拒绝", userReason: "这个改法不要" });
  expect((await runGit(t.repo, ["log", "-1", "--format=%B", archived.ref])).stdout).toContain("这个改法不要");
  expect((await runGit(t.repo, ["show", `${archived.ref}:bundles/my-read/plugins/filesystem-read/src/line-range.ts`])).stdout).toContain("// reject-edit");
  expect((await evolutionHistory(t.dataRoot)).find(entry => entry.id.startsWith("refs/archive/reject-edit-"))).toMatchObject({ result: "rejected", source: { kind: "harness-engineer", userReason: "这个改法不要" } });
  // Archived under refs/archive and not in main.
  expect((await runGit(t.repo, ["log", "--format=%s", "main"])).stdout).not.toContain("reject-edit");
}, 60_000);

it("a failed apply is recorded on the edit and retry runs the step again; the old version keeps running meanwhile", async () => {
  const { evaluation } = fakeEvaluation(PASSED);
  const t = await setup({ evaluation });
  let fail = true;
  const harness: PluginEditsHarness = { ...t.harness, applyInPlace: async (selection, context) => (fail && !context.edit.endsWith("-restore") ? { ok: false, failure: { stage: "apply", message: "加载失败", nextStep: "重试" } } : t.harness.applyInPlace(selection, context)) };
  const edits = t.another({ harness, evaluation });
  await edits.open();
  await evaluated(t, edits, "retry-edit");

  expect(await edits.decide("retry-edit", "approve")).toEqual({ outcome: "failed", message: "加载失败" });
  expect(await readEdit(t.dataRoot, "retry-edit")).toMatchObject({ status: "apply-failed", statusNote: "加载失败", failure: { message: "加载失败" } });
  expect(await edits.evolutionEdits()).toEqual([expect.objectContaining({ status: "failed", statusNote: "加载失败" })]);
  expect((await readApprovedState(t.dataRoot)).notices ?? []).toEqual([]);
  await expect(edits.decide("retry-edit", "approve")).rejects.toThrow(/不能批准/);

  fail = false;
  expect(await edits.retry("retry-edit")).toEqual({ outcome: "approved", effective: "next-step", applied: true });
  expect(await readEdit(t.dataRoot, "retry-edit")).toBeUndefined();
  await edits.close();
}, 90_000);

it("after a restart every waiting status is restored from disk, queued approvals continue and an evaluation that was cut off runs again", async () => {
  const hang = fakeEvaluation(request => (request.editName === "cut-off" ? new Promise<EvaluationOutcome>(() => undefined) : Promise.resolve(PASSED)));
  const t = await setup({ evaluation: hang.evaluation });
  for (const name of ["is-pending", "is-queued", "is-expired", "is-failed"]) await evaluated(t, t.edits, name);
  await copyEdit(t.edits, "cut-off", "engineer-1");
  await t.edits.submit("cut-off", "c", {}, { reason: "r", evidence: EVIDENCE });
  await vi.waitFor(() => expect(hang.calls.evaluate.map(request => request.editName)).toContain("cut-off"));
  expect((await readEdit(t.dataRoot, "cut-off"))?.status).toBe("evaluating");
  await t.edits.close();
  // The earlier run left them in these statuses.
  const put = async (name: string, change: Parameters<typeof writeEdit>[1] extends infer R ? Partial<R> : never) => writeEdit(t.dataRoot, { ...(await readEdit(t.dataRoot, name))!, ...change });
  await put("is-queued", { status: "approved-queued", statusChangedAt: "2026-12-02T00:00:00.000Z" });
  await put("is-expired", { status: "expired", statusNote: "和 main 冲突", statusChangedAt: "2026-12-02T00:00:01.000Z" });
  await put("is-failed", { status: "apply-failed", statusNote: "加载失败", statusChangedAt: "2026-12-02T00:00:02.000Z" });

  // A new instance on the same data root, read before it opens: what the page would list.
  const statuses = async (edits: PluginEdits) => Object.fromEntries((await edits.evolutionEdits()).map(detail => [detail.id, detail.status]));
  expect(await statuses(t.another({}))).toEqual({ "is-pending": "pending-review", "is-queued": "approved", "is-expired": "expired", "is-failed": "failed", "cut-off": "evaluating" });

  // Opening it: the cut-off evaluation runs again, and the queued approval takes the free slot and applies.
  const resumed = fakeEvaluation(PASSED);
  const second = t.another({ evaluation: resumed.evaluation });
  const reviewed = reaches(second, "cut-off", "pending-review");
  const applied = reaches(second, "is-queued", "removed");
  await second.open();
  await Promise.all([reviewed, applied]);
  expect(resumed.calls.evaluate.map(request => request.editName)).toEqual(["cut-off"]);
  expect(await statuses(second)).toEqual({ "is-pending": "pending-review", "is-expired": "expired", "is-failed": "failed", "cut-off": "pending-review" });
  expect((await history(t.dataRoot, "all")).commits[0]?.fields?.trigger).toBe("Harness 工程师");
  expect(t.errors).toEqual([]);
  await second.close();
}, 180_000);

it("harness_inspect history returns every commit, not just the latest 20", async () => {
  const t = await setup();
  for (let index = 0; index < 25; index++) await runGit(t.repo, ["commit", "--allow-empty", "-m", `历史 ${index}`]);
  const view = await t.edits.inspect({ query: "history" });
  expect(view.query === "history" && view.commits.length).toBe(26);
}, 60_000);

it("forwards up to three requested replay sessions and reason to the evaluator and keeps replay in the detail", async () => {
  const replay = { status: "skipped" as const, reason: "没有可回放的会话", sessions: [] };
  const { evaluation, calls } = fakeEvaluation({ ...PASSED, replay });
  const t = await setup({ evaluation }); await copyEdit(t.edits, "with-replay", "engineer-1");
  const done = reaches(t.edits, "with-replay", "pending-review");
  await t.edits.submit("with-replay", "回放检查", {}, { reason: "读文件不对", evidence: EVIDENCE, replay: ["s-1", "s-2", "s-3"] }); await done;
  expect(calls.evaluate[0]).toMatchObject({ replay: ["s-1", "s-2", "s-3"], reason: "读文件不对" });
  expect((await t.edits.evolutionEdits())[0]?.review).toMatchObject({ replay, replaySessions: ["s-1", "s-2", "s-3"] });
  await t.edits.close();
}, 60_000);

it("stores active rationale and evidence, ignores replay and uses the active evaluation label", async () => {
  const t = await setup(); await copyEdit(t.edits, "active-reason");
  await t.edits.submit("active-reason", "改一行", {}, { reason: "用户指出说明有错", evidence: EVIDENCE, replay: ["s-1"] });
  expect((await history(t.dataRoot, 1)).commits[0]?.fields).toMatchObject({ rationale: "用户指出说明有错；读文件总是读到旧内容（会话 s-9）", evaluation: "未评估：主动修改，用户当场验证" });
}, 60_000);
