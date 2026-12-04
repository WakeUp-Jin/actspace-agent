import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, type StartupSelection } from "@actspace/boot";
import { agentProfileFile, ensureRepo, harnessPaths, headOf, INITIAL_PROFILE, runGit } from "@actspace/harness-repo";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATED_AGENT_NAME, migrateToMyAgent, readAgentMigrationMarker } from "../migrate.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

/** A data root as an app from before the Agents left it: one root profile enabling `old`, approved and last-good selections. */
async function legacy(options: { withResults?: boolean } = {}) {
  const dataRoot = await tempDir("actspace-migrate-");
  const { repo } = harnessPaths(dataRoot);
  await ensureRepo(dataRoot);
  if (options.withResults === false) return { dataRoot, repo, selection: undefined as StartupSelection | undefined };
  await writeFile(join(repo, "harness.yml"), "bundles:\n  - old\noverrides: []\n");
  await runGit(repo, ["add", "-A"]);
  await runGit(repo, ["commit", "-m", "升级前的修改"]);
  const selection: StartupSelection = { commit: (await headOf(repo))!, hostDigest: "sha256-host", bundles: { old: "sha256-old" }, hostEntries: [] };
  await writeApprovedState(dataRoot, { schemaVersion: 1, fallbacks: [], approved: selection, lastGood: selection });
  return { dataRoot, repo, selection };
}

function agentsSpy(failures = 0) {
  const created: { id: string; name: string; description: string }[] = [];
  let left = failures;
  return { created, createAgent: async (input: { id: string; name: string; description: string }) => { if (left-- > 0) throw new Error("名册写不进去"); created.push(input); } };
}

describe("upgrade migration to 「我的 Agent」", () => {
  it("moves the old results into one global Agent and sends the base back to the built-in Harness", async () => {
    const { dataRoot, repo, selection } = await legacy();
    const spy = agentsSpy();
    const result = await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent });
    expect(result.status).toBe("migrated");
    const agentId = (result as { agentId: string }).agentId;
    expect(agentId).toMatch(/^agt_/);
    expect(spy.created).toEqual([{ id: agentId, name: MIGRATED_AGENT_NAME, description: expect.any(String) }]);
    // The profile is the Agent's now, and the root is the empty one.
    expect(await readFile(join(repo, agentProfileFile(agentId)), "utf8")).toContain("old");
    expect(await readFile(join(repo, "harness.yml"), "utf8")).toBe(INITIAL_PROFILE);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("");
    // The Agent starts with what was approved (pointing at the commit that holds its profile); the base has no custom state left.
    const own = await readApprovedState(dataRoot, agentId);
    expect(own.approved?.bundles).toEqual(selection!.bundles);
    expect(own.approved?.commit).toBe(await headOf(repo));
    expect(own.lastGood?.bundles).toEqual(selection!.bundles);
    const base = await readApprovedState(dataRoot);
    expect(base.approved).toBeUndefined();
    expect(base.lastGood).toBeUndefined();
    expect(await readAgentMigrationMarker(dataRoot)).toMatchObject({ status: "done", agentId });
  }, 30_000);

  it("a second start does not repeat it", async () => {
    const { dataRoot, repo } = await legacy();
    const spy = agentsSpy();
    const first = await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent });
    const head = await headOf(repo);
    const second = await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent });
    expect(second).toEqual({ status: "already", agentId: (first as { agentId: string }).agentId });
    expect(spy.created).toHaveLength(1);
    expect(await headOf(repo)).toBe(head);
  }, 30_000);

  it("nothing from before: nothing is created, and it is not looked at again", async () => {
    const { dataRoot, repo } = await legacy({ withResults: false });
    const head = await headOf(repo);
    const spy = agentsSpy();
    expect(await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent })).toEqual({ status: "none" });
    expect(spy.created).toEqual([]);
    expect(await headOf(repo)).toBe(head);
    expect(await readAgentMigrationMarker(dataRoot)).toMatchObject({ status: "none" });
    // Results written afterwards (by the base, in a later version) are not a migration.
    expect(await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent })).toEqual({ status: "already" });
  }, 30_000);

  it("a failure leaves the marker started; the next start finishes the same Agent, once, with nothing half-visible", async () => {
    const { dataRoot, repo } = await legacy();
    const spy = agentsSpy(1);
    const failed = await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent });
    expect(failed.status).toBe("failed");
    const marker = await readAgentMigrationMarker(dataRoot);
    expect(marker).toMatchObject({ status: "started" });
    const agentId = (marker as { agentId: string }).agentId;
    const commits = (await runGit(repo, ["rev-list", "--count", "main"])).stdout.trim();

    const retried = await migrateToMyAgent({ dataRoot, createAgent: spy.createAgent });
    expect(retried).toEqual({ status: "migrated", agentId });
    expect(spy.created).toHaveLength(1);
    expect((await runGit(repo, ["rev-list", "--count", "main"])).stdout.trim()).toBe(commits);
    expect((await readApprovedState(dataRoot, agentId)).approved?.bundles).toEqual({ old: "sha256-old" });
    expect((await readApprovedState(dataRoot)).approved).toBeUndefined();
  }, 30_000);

  it("an uncommitted change in the checkout stops it before anything moves", async () => {
    const { dataRoot, repo, selection } = await legacy();
    await writeFile(join(repo, "stray.txt"), "手改\n");
    const result = await migrateToMyAgent({ dataRoot, createAgent: agentsSpy().createAgent });
    expect(result.status).toBe("failed");
    expect(await readFile(join(repo, "harness.yml"), "utf8")).toContain("old");
    expect((await readApprovedState(dataRoot)).approved?.bundles).toEqual(selection!.bundles);
  }, 30_000);

  it("an edit that was still waiting for a restart ends as failed instead of going on in the base", async () => {
    const { dataRoot, selection } = await legacy();
    const state = await readApprovedState(dataRoot);
    await writeApprovedState(dataRoot, { ...state, pending: { ...selection!, edit: "waiting-edit" } });
    const result = await migrateToMyAgent({ dataRoot, createAgent: agentsSpy().createAgent });
    expect(result.status).toBe("migrated");
    expect((await readApprovedState(dataRoot)).pending).toBeUndefined();
  }, 30_000);
});
