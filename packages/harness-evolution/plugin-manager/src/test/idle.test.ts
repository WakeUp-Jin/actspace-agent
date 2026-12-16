import { afterEach, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState } from "@actspace/boot";
import { createAgentConfig, headOf, readEdit, runGit } from "@actspace/harness-repo";
import { copyEdit, setup } from "./edits-fixture.js";
import type { PluginEditsHarness } from "../edits.js";
import { finishPendingEdit, restartNoticeText } from "../restart.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);

async function fixture(fail = false) {
  const t = await setup();
  let work: ((apply: PluginEditsHarness["applyInPlace"]) => Promise<void>) | undefined;
  let deliveries = 0;
  const edits = t.another({ timing: { kernelEntries: new Set(["filesystem-read"]), contextSourceEntries: new Set(), selfEntries: new Set() },
    harness: { ...t.harness, users: () => 1, onIdle: fn => { work = fn; return () => { work = undefined; }; } },
    deliverNotices: async () => { deliveries++; },
  });
  const run = (apply = t.harness.applyInPlace) => work?.(fail ? async () => ({ ok: false, failure: { stage: "apply", pluginId: "custom.my-read", message: "original error", stack: "original stack", nextStep: "fix" } }) : apply);
  await copyEdit(edits, "idle-edit");
  const submitted = await edits.submit("idle-edit", "idle edit", {});
  expect(submitted).toMatchObject({ application: "pending-idle", effective: "idle" });
  expect((await readEdit(t.dataRoot, "idle-edit"))?.status).toBe("pending-idle");
  return { ...t, edits, run, deliveries: () => deliveries };
}

it("returns while busy, then merges and delivers the result when idle", async () => {
  const t = await fixture(); expect(t.applied).toHaveLength(0);
  const view = await t.edits.inspect({ query: "edits" }); expect(view).toMatchObject({ harnessUsers: 1 });
  await t.run();
  expect((await readApprovedState(t.dataRoot)).pending).toBeUndefined();
  expect((await readApprovedState(t.dataRoot)).notices).toEqual([expect.objectContaining({ sessionId: "session-1", status: "applied" })]);
  expect(t.deliveries()).toBe(1);
}, 60_000);

it("keeps the old approved choice, clears pending and delivers the original apply failure", async () => {
  const t = await fixture(true); await t.run();
  const state = await readApprovedState(t.dataRoot);
  expect(state.pending).toBeUndefined(); expect(state.approved).toBeUndefined();
  expect(state.notices).toEqual([expect.objectContaining({ status: "apply-failed", template: expect.objectContaining({ variables: expect.objectContaining({ message: expect.stringContaining("original error") }) }) })]);
  expect(restartNoticeText(state.notices![0]!, t.texts.get)).not.toMatch(/fix|改了再提交|详情用/);
  expect(await readEdit(t.dataRoot, "idle-edit")).toMatchObject({ status: "editing", failure: { stage: "apply", pluginId: "custom.my-read", stack: "original stack" } });
  expect(t.deliveries()).toBe(1);
}, 60_000);

it("discards a pending idle edit without applying it", async () => {
  const t = await fixture(); await t.edits.discard("idle-edit", "cancel"); await t.run();
  expect(t.applied).toHaveLength(0); expect((await readApprovedState(t.dataRoot)).pending).toBeUndefined();
}, 60_000);

it("restores approved entries in place if idle loading succeeds but the merge fails", async () => {
  const t = await fixture();
  await t.run(async (...args) => {
    const result = await t.harness.applyInPlace(...args);
    await writeFile(join(t.repo, "dirty.md"), "uncommitted\n");
    return result;
  });
  expect(t.applied).toHaveLength(2);
  expect(t.applied.every(item => item.way === "in-place")).toBe(true);
  expect(t.harness.running()?.entries.find(entry => entry.entryId === "filesystem-read")?.artifactId).toBe("sha256-kernel");
  const notice = (await readApprovedState(t.dataRoot)).notices![0]!;
  expect(restartNoticeText(notice, t.texts.get)).not.toMatch(/重新提交|按 harness_inspect/);
  expect((await readApprovedState(t.dataRoot)).notices).toEqual([expect.objectContaining({ status: "merge-failed", template: expect.objectContaining({ variables: expect.objectContaining({ recovery: "已换回已批准的版本" }) }) })]);
}, 60_000);

it("finishes settings switches immediately when already idle", async () => {
  const t = await setup();
  const edits = t.another({ timing: { kernelEntries: new Set(["filesystem-read"]), contextSourceEntries: new Set(), selfEntries: new Set() } });
  await copyEdit(edits, "idle-edit");
  expect(await edits.submit("idle-edit", "idle", {})).toMatchObject({ application: "applied", effective: "idle" });
  expect(await edits.setBundleEnabled("my-read", false)).toMatchObject({ application: "applied", effective: "idle" });
  expect((await readApprovedState(t.dataRoot)).pending).toBeUndefined();
  expect(t.harness.running()?.entries.find(entry => entry.entryId === "filesystem-read")?.artifactId).toBe("sha256-kernel");
}, 60_000);

it("leaves pending on exit so the launcher can finish the same edit", async () => {
  const t = await fixture(); await t.edits.close();
  expect((await readApprovedState(t.dataRoot)).pending?.edit).toBe("idle-edit");
  expect(await finishPendingEdit({ dataRoot: t.dataRoot }, { ok: true })).toMatchObject({ status: "applied", edit: "idle-edit" });
}, 60_000);

it("rebuilds the idle selection against a new main before applying", async () => {
  const t = await fixture();
  await createAgentConfig(t.dataRoot, "agt_new", "new guidance");
  const updated = await headOf(t.repo);
  await t.run();
  const applied = t.applied[0]!.selection.commit;
  expect((await runGit(t.repo, ["rev-parse", applied + "^1"])).stdout.trim()).toBe(updated);
  expect((await runGit(t.repo, ["rev-parse", applied + "^{tree}"])).stdout).toBe((await runGit(t.repo, ["rev-parse", "main^{tree}"])).stdout);
  expect(t.errors).toEqual([]);
}, 60_000);

it("does not activate a waiting candidate with a dirty main checkout", async () => {
  const t = await fixture();
  await writeFile(join(t.repo, "dirty.md"), "uncommitted");
  await t.run();
  expect(t.applied).toEqual([]);
  expect((await readEdit(t.dataRoot, "idle-edit"))?.failure?.message).toContain("dirty.md");
}, 60_000);
