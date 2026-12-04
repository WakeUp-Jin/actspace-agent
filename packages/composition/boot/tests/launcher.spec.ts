import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvedStatePath, chooseSelection, clearTrying, listAgentStateIds, markSucceeded, markTrying, nextLevel, prepareLaunch, readApprovedState, recordFallback, writeApprovedState, type ApprovedState, type StartupSelection } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function dataRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "actspace-launcher-"));
  roots.push(root);
  return root;
}

const sel = (commit: string): StartupSelection => ({ commit, hostDigest: "d", bundles: { b: `artifact-${commit}` }, hostEntries: [] });
const full: ApprovedState = { schemaVersion: 1, pending: { ...sel("p"), edit: "e" }, approved: sel("a"), lastGood: sel("g"), fallbacks: [] };

describe("chooseSelection", () => {
  it("picks the highest level that has a selection", () => {
    expect(chooseSelection(full, { customDisabled: false })).toMatchObject({ level: "pending", selection: { commit: "p" } });
    expect(chooseSelection({ ...full, pending: undefined }, { customDisabled: false })).toMatchObject({ level: "approved", selection: { commit: "a" } });
    expect(chooseSelection({ schemaVersion: 1, lastGood: sel("g"), fallbacks: [] }, { customDisabled: false })).toMatchObject({ level: "last-good", selection: { commit: "g" } });
    expect(chooseSelection({ schemaVersion: 1, fallbacks: [] }, { customDisabled: false })).toEqual({ level: "builtin" });
    expect(chooseSelection(full, { customDisabled: false, from: "last-good" })).toMatchObject({ level: "last-good" });
  });

  it("gives builtin when custom plugins are switched off", () => {
    expect(chooseSelection(full, { customDisabled: true })).toEqual({ level: "builtin" });
  });

  it("never picks a commit that crashed the process, at any level", () => {
    expect(chooseSelection({ ...full, trying: { commit: "p", startedAt: "t" } }, { customDisabled: false })).toMatchObject({ level: "approved" });
    expect(chooseSelection({ ...full, lastGood: sel("a"), trying: { commit: "a", startedAt: "t" } }, { customDisabled: false })).toMatchObject({ level: "pending" });
    expect(chooseSelection({ ...full, pending: undefined, lastGood: sel("a"), trying: { commit: "a", startedAt: "t" } }, { customDisabled: false })).toEqual({ level: "builtin" });
    expect(chooseSelection({ ...full, crashed: ["p", "a"] }, { customDisabled: false })).toMatchObject({ level: "last-good", selection: { commit: "g" } });
  });
});

describe("nextLevel", () => {
  it("follows pending → approved → last-good → builtin", () => {
    expect(nextLevel("pending")).toBe("approved");
    expect(nextLevel("approved")).toBe("last-good");
    expect(nextLevel("last-good")).toBe("builtin");
    expect(nextLevel("builtin")).toBeUndefined();
  });
});

describe("state updates", () => {
  it("a leftover trying mark: the commit is recorded and listed as crashed, so no later start tries it again", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full);
    await markTrying(root, "a");
    expect(await prepareLaunch(root, { customDisabled: false })).toMatchObject({ level: "pending", selection: { commit: "p" } });
    let state = await readApprovedState(root);
    expect(state.trying).toBeUndefined();
    expect(state.crashed).toEqual(["a"]);
    expect(state.fallbacks).toEqual([expect.objectContaining({ scope: "host", commit: "a", failure: { message: expect.stringContaining("不再尝试") } })]);
    // The next two starts (pending gone) still skip it.
    await writeApprovedState(root, { ...state, pending: undefined });
    for (let start = 0; start < 2; start += 1) expect(await prepareLaunch(root, { customDisabled: false })).toMatchObject({ level: "last-good", selection: { commit: "g" } });
    state = await readApprovedState(root);
    expect(state.fallbacks).toHaveLength(1);
  });

  it("a crash at pending is handed back, not recorded, so the edit's failure path records it once", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full);
    await markTrying(root, "p");
    const launch = await prepareLaunch(root, { customDisabled: false });
    expect(launch).toMatchObject({ level: "approved", selection: { commit: "a" }, crashedPending: { edit: "e", commit: "p", message: expect.stringContaining("中途退出") } });
    const state = await readApprovedState(root);
    expect(state).toMatchObject({ crashed: ["p"], pending: { commit: "p" }, fallbacks: [] });
    expect(state.trying).toBeUndefined();
  });

  it("a corrupt approved.json is moved aside and startup goes on from an empty state that says why", async () => {
    const root = await dataRoot();
    await mkdir(join(root, "harness", "state"), { recursive: true });
    await writeFile(approvedStatePath(root), "{ not json", "utf8");
    expect(await prepareLaunch(root, { customDisabled: false })).toMatchObject({ level: "builtin" });
    const state = await readApprovedState(root);
    expect(state.fallbacks).toEqual([expect.objectContaining({ scope: "host", failure: { message: expect.stringMatching(/not valid JSON.*corrupt-/) } })]);
    expect((await readdir(join(root, "harness", "state"))).filter((name) => name.startsWith("approved.json.corrupt-"))).toHaveLength(1);
  });

  it("clearTrying drops the mark without a record", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full);
    await markTrying(root, "p");
    await clearTrying(root);
    expect(await readApprovedState(root)).toEqual(full);
  });

  it("markSucceeded clears trying and updates lastGood; builtin keeps lastGood", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full);
    await markTrying(root, "a");
    await markSucceeded(root, "approved", sel("a"));
    expect(await readApprovedState(root)).toMatchObject({ lastGood: { commit: "a" } });
    expect((await readApprovedState(root)).trying).toBeUndefined();
    await markSucceeded(root, "builtin");
    expect((await readApprovedState(root)).lastGood?.commit).toBe("a");
  });

  it("recordFallback keeps the latest 20; it keeps the trying mark unless asked to clear it", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full);
    await markTrying(root, "a");
    for (let index = 0; index < 25; index += 1) await recordFallback(root, { at: `t${index}`, scope: "bundle", bundle: "b", commit: "a", failure: { message: `m${index}` } });
    let state = await readApprovedState(root);
    expect(state.fallbacks).toHaveLength(20);
    expect(state.fallbacks[0]!.at).toBe("t5");
    // A bundle skipped inside a start that goes on: a crash later in the same start must still be seen.
    expect(state.trying?.commit).toBe("a");
    await recordFallback(root, { at: "x", scope: "host", commit: "other", failure: { message: "m" } }, { clearTrying: true });
    expect((await readApprovedState(root)).trying?.commit).toBe("a");
    await recordFallback(root, { at: "y", scope: "host", commit: "a", failure: { message: "m" } }, { clearTrying: true });
    state = await readApprovedState(root);
    expect(state.trying).toBeUndefined();
  });
});

describe("approved state per Agent", () => {
  const X = "agt_xxxxxxxxxxxx";
  const Y = "agt_yyyyyyyyyyyy";

  it("keeps one state file per Agent, apart from the base's", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, { schemaVersion: 1, approved: sel("base"), fallbacks: [] });
    await writeApprovedState(root, { schemaVersion: 1, approved: sel("x"), fallbacks: [] }, X);
    expect(approvedStatePath(root, X)).not.toBe(approvedStatePath(root));
    expect((await readApprovedState(root)).approved?.commit).toBe("base");
    expect((await readApprovedState(root, X)).approved?.commit).toBe("x");
    expect(await readApprovedState(root, Y)).toEqual({ schemaVersion: 1, fallbacks: [] });
    expect(await listAgentStateIds(root)).toEqual([X]);
  });

  it("an Agent's launch chooses from its own state: pending, approved, last-good, builtin", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, { ...full, pending: undefined }, X);
    expect(await prepareLaunch(root, { customDisabled: false, harnessId: X })).toMatchObject({ level: "approved", selection: { commit: "a" } });
    // The base has nothing: it starts builtin whatever the Agents have.
    expect(await prepareLaunch(root, { customDisabled: false })).toMatchObject({ level: "builtin" });
    expect(await prepareLaunch(root, { customDisabled: false, harnessId: Y })).toMatchObject({ level: "builtin" });
  });

  it("a crash mark and a fallback of one Agent do not move another's", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, full, X);
    await writeApprovedState(root, full, Y);
    await markTrying(root, "p", () => new Date(), X);
    await recordFallback(root, { at: "t", scope: "harness", commit: "p", failure: { message: "boom" } }, { clearTrying: true, harnessId: X });
    await markSucceeded(root, "approved", sel("a"), X);
    const x = await readApprovedState(root, X);
    expect(x.fallbacks).toHaveLength(1);
    expect(x.trying).toBeUndefined();
    const y = await readApprovedState(root, Y);
    expect(y.fallbacks).toEqual([]);
    expect(y.trying).toBeUndefined();
    expect(y.pending?.commit).toBe("p");
    expect((await readApprovedState(root)).fallbacks).toEqual([]);
  });
});
