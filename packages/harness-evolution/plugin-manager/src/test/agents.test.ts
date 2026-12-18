import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readApprovedState, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { loadArtifact, type SelectionRecord } from "@actspace/harness-control";
import { recordMainHead, agentProfileFile, checkComposition, runGit } from "@actspace/harness-repo";
import { afterEach, describe, expect, it } from "vitest";
import { COORDINATOR_NO_EVOLUTION, type EditTarget, type PluginEditsAgents, type PluginEditsHarness } from "../edits.js";
import { cleanTempDirs, BASE, NO_HOST, sharedModules } from "./fixtures.js";
import { checkoutEdit, commitFiles, setup } from "./edits-fixture.js";

afterEach(cleanTempDirs);

const X = "agt_xxxxxxxxxxxx";
const Y = "agt_yyyyyyyyyyyy";
const EMPTY: Patch = { id: "custom-bundles", provenance: "harness-repo", operations: [] };

type T = Awaited<ReturnType<typeof setup>>;

/** Stands in for `HarnessControl` with several Harnesses: `loaded` ones run (the others are not mounted), each apply is recorded with its id. */
function multiHarness(t: T, loaded: readonly string[], modules: Awaited<ReturnType<typeof sharedModules>>) {
  const running = new Map<string, ReturnType<PluginEditsHarness["running"]>>(loaded.map(id => [id, BASE.composition]));
  const applied: { id: string; selection: StartupSelection }[] = [];
  const artifactRoot = join(t.dataRoot, "artifacts");
  const apply = (defaultId: string | undefined) => async (selection: StartupSelection, _context: { edit: string }, id: string | undefined = defaultId) => {
    const harnessId = id ?? "main";
    applied.push({ id: harnessId, selection });
    const artifacts = await Promise.all(Object.values(selection.bundles).map(bundle => loadArtifact(artifactRoot, bundle)));
    const checked = checkComposition({ base: BASE, patches: { harness: selection.harnessPatch ?? EMPTY, host: { ...EMPTY, id: "custom-bundles-host" }, artifacts, custom: [] }, host: { ...NO_HOST, sharedModules: modules } });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures));
    running.set(harnessId, checked.composition);
    return { ok: true as const, record: { harnessId, revision: applied.length } as SelectionRecord };
  };
  const harness: PluginEditsHarness = {
    running: id => running.get(id ?? "main"),
    applyInPlace: apply(undefined),
    users: () => 0,
    onIdle: () => () => {},
  };
  return { harness, applied, running };
}

/** The roster and the Sessions: who owns which Session, who exists, and what growth created. */
function fakeAgents(owners: Record<string, EditTarget>, known: string[]) {
  const roster = new Set(known);
  const created: Parameters<PluginEditsAgents["create"]>[0][] = [];
  const adopted: [string, string][] = [];
  const removed: string[] = [];
  const port: PluginEditsAgents = {
    targetOf: sessionId => owners[sessionId] ?? { kind: "base" },
    exists: async id => roster.has(id),
    nameOf: async id => (roster.has(id) ? `名字 ${id.slice(4, 7)}` : undefined),
    create: async input => { created.push(input); roster.add(input.agentId); },
    adopt: async (sessionId, agentId) => { adopted.push([sessionId, agentId]); owners[sessionId] = { kind: "agent", agentId }; },
    remove: async id => { removed.push(id); roster.delete(id); },
  };
  return { port, created, adopted, removed, roster };
}

async function world(options: { owners?: Record<string, EditTarget>; loaded?: readonly string[]; known?: string[]; approve?: Parameters<typeof setup>[0] extends infer O ? O extends { approve?: infer A } ? A : never : never } = {}) {
  const t = await setup(options.approve ? { approve: options.approve } : {});
  const owners: Record<string, EditTarget> = options.owners ?? { sx: { kind: "agent", agentId: X }, sy: { kind: "agent", agentId: Y }, sb: { kind: "base" } };
  const multi = multiHarness(t, options.loaded ?? [], await sharedModules());
  const agents = fakeAgents(owners, options.known ?? [X, Y]);
  const edits = t.another({ harness: multi.harness, agents: agents.port });
  await edits.open();
  return { ...t, edits, multi, agents, owners };
}

/** Starts `name` for `sessionId` with a private copy of the read-file plugin and changes one line. */
async function copyFor(edits: PluginEditsAgentsEdits, sessionId: string, name: string, bundle: string): Promise<{ worktree: string; name: string }> {
  const { record } = await checkoutEdit(edits, { name, purpose: "读文件时多给一行提示", sessionId, copy: ["filesystem-read"], bundle });
  const file = join(record.worktree, `bundles/${bundle}/plugins/filesystem-read/src/line-range.ts`);
  await writeFile(file, `// ${name}\n${await readFile(file, "utf8")}`);
  await commitFiles(record);
  return record;
}
type PluginEditsAgentsEdits = T["edits"];

const bundlesOf = async (dataRoot: string, agentId?: string) => Object.keys((await readApprovedState(dataRoot, agentId)).approved?.bundles ?? {}).sort();

describe("edits per Agent", () => {
  it("X edits a package only X uses: X's next turn sees it, the base and Y do not", async () => {
    const t = await world({ loaded: ["main", X, Y] });
    await copyFor(t.edits, "sx", "my-read", "my-read");
    const result = await t.edits.submit("my-read", "改一行", {}, {}, { sessionId: "sx" });
    expect(result.application).toBe("applied");
    // Only X's Harness was switched.
    expect(t.multi.applied.map(item => item.id)).toEqual([X]);
    expect(await bundlesOf(t.dataRoot, X)).toEqual(["my-read"]);
    expect(await bundlesOf(t.dataRoot)).toEqual([]);
    expect(await bundlesOf(t.dataRoot, Y)).toEqual([]);
    // The roster's configuration summary is the approved state of that Agent only.
    expect(await t.edits.agentConfig(X)).toEqual({ bundles: ["my-read"], contextFiles: [] });
    expect(await t.edits.agentConfig(Y)).toEqual({ bundles: [], contextFiles: [] });
    expect(await t.edits.agentConfig("agt_neverapproved")).toEqual({ bundles: [], contextFiles: [] });
    // The enabled list is the Agent's own file; the base's root file did not change.
    expect(await runGit(t.repo, ["show", `main:${agentProfileFile(X)}`]).then(r => r.stdout)).toContain("my-read");
    expect(await runGit(t.repo, ["show", "main:harness.yml"]).then(r => r.stdout)).not.toContain("my-read");
    expect(t.multi.running.get(X)!.entries.find(entry => entry.entryId === "filesystem-read")?.artifactId).not.toBe("sha256-kernel");
    expect(t.multi.running.get(Y)!.entries.find(entry => entry.entryId === "filesystem-read")?.artifactId).toBe("sha256-kernel");
    expect(t.approvals[0]!.agent).toEqual({ id: X, name: expect.any(String) });
    // The history is per Agent.
    expect(await t.edits.evolutionHistory({ agentId: X })).toHaveLength(1);
    expect(await t.edits.evolutionHistory({ agentId: Y })).toEqual([]);
  }, 90_000);

  it("agentConfig lists an Agent's own context files, not the other Agents'", async () => {
    const t = await world({ loaded: [] });
    for (const [id, name] of [[X, "rules.md"], [X, "skills/check/SKILL.md"], [Y, "other.md"]] as const) {
      const file = join(t.repo, `agents/${id}/context/${name}`);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, "文本\n");
    }
    await runGit(t.repo, ["add", "-A"]);
    await runGit(t.repo, ["commit", "-m", "文本"]);
    await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
    expect(await t.edits.agentConfig(X)).toEqual({ bundles: [], contextFiles: ["rules.md", "skills/check/SKILL.md"] });
    expect(await t.edits.agentConfig(Y)).toEqual({ bundles: [], contextFiles: ["other.md"] });
  }, 60_000);

  it("an Agent whose Harness is not loaded gets the approved version at its next turn (nothing is applied)", async () => {
    const t = await world({ loaded: ["main"] });
    await copyFor(t.edits, "sx", "my-read", "my-read");
    const result = await t.edits.submit("my-read", "改一行", {}, {}, { sessionId: "sx" });
    expect(result).toMatchObject({ application: "applied", effective: "next-step" });
    expect(t.multi.applied).toEqual([]);
    expect(await bundlesOf(t.dataRoot, X)).toEqual(["my-read"]);
  }, 90_000);

  it("two Agents can have edits of the same name without interfering", async () => {
    const t = await world({ loaded: [X, Y] });
    await copyFor(t.edits, "sx", "tune", "x-read");
    await copyFor(t.edits, "sy", "tune", "y-read");
    const submittedX = await t.edits.submit("tune", "X 的", {}, {}, { sessionId: "sx" });
    expect(submittedX.application, JSON.stringify(submittedX.failures)).toBe("applied");
    // Y's edit with the same name is still its own, still open, and still submits.
    expect((await t.edits.evolutionEdits({ agentId: Y })).length).toBe(0);
    const submittedY = await t.edits.submit("tune", "Y 的", {}, {}, { sessionId: "sy" });
    expect(submittedY.application, JSON.stringify(submittedY.failures)).toBe("applied");
    expect(await bundlesOf(t.dataRoot, X)).toEqual(["x-read"]);
    expect(await bundlesOf(t.dataRoot, Y)).toEqual(["y-read"]);
    expect(t.multi.applied.map(item => item.id)).toEqual([X, Y]);
  }, 90_000);

  it("X edits a package X and Y both enable: refused with the shared-bundle diagnostic; after copying it goes through and Y keeps the original", async () => {
    const t = await world({ loaded: [X, Y] });
    await copyFor(t.edits, "sx", "my-read", "my-read");
    expect((await t.edits.submit("my-read", "改一行", {}, {}, { sessionId: "sx" })).application).toBe("applied");
    // Y starts to use the same package (the person enables it in Y's list).
    const profile = agentProfileFile(Y);
    await runGit(t.repo, ["checkout", "main"]);
    const { writeFile: write, mkdir } = await import("node:fs/promises");
    await mkdir(join(t.repo, "agents", Y), { recursive: true });
    await write(join(t.repo, profile), "bundles:\n  - my-read\noverrides: []\n");
    await runGit(t.repo, ["add", "-A"]);
    await runGit(t.repo, ["commit", "-m", "Y 也启用 my-read"]);
    await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());

    const { record } = await checkoutEdit(t.edits, { name: "more", purpose: "再改一行", sessionId: "sx" });
    const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
    await writeFile(file, `// more\n${await readFile(file, "utf8")}`);
    await commitFiles(record);
    const refused = await t.edits.submit("more", "再改", {}, {}, { sessionId: "sx" });
    expect(refused.application).toBe("check-failed");
    expect(refused.failures?.[0]?.message).toContain("my-read");
    expect(refused.failures?.[0]).toMatchObject({ check: "shared-bundle", nextStep: "" });
    expect(t.approvals).toHaveLength(1);

    // The instruction: the same edit gets a copy of the package, and X switches to the copy.
    await t.edits.copy({ name: "more", copy: ["bundle:my-read"], bundle: "my-read-x" }, { sessionId: "sx" });
    await commitFiles(record);
    const passed = await t.edits.submit("more", "再改", {}, {}, { sessionId: "sx" });
    expect(passed.application).toBe("applied");
    expect(await runGit(t.repo, ["show", `main:${agentProfileFile(X)}`]).then(r => r.stdout)).toContain("my-read-x");
    expect(await runGit(t.repo, ["show", `main:${profile}`]).then(r => r.stdout)).toContain("my-read");
    expect(await runGit(t.repo, ["show", "main:bundles/my-read/plugins/filesystem-read/src/line-range.ts"]).then(r => r.stdout)).not.toContain("// more");
    expect(await runGit(t.repo, ["show", "main:bundles/my-read-x/plugins/filesystem-read/src/line-range.ts"]).then(r => r.stdout)).toContain("// more");
  }, 120_000);

  it("an Agent's plugin that depends on the session projection builder is checked like any other plugin and goes through", async () => {
    const t = await world({ loaded: ["main", X] });
    const { record } = await checkoutEdit(t.edits, { name: "proj", purpose: "投影", sessionId: "sx", copy: ["filesystem-read"], bundle: "proj-read" });
    const manifest = join(record.worktree, "bundles/proj-read/plugins/filesystem-read/manifest.json");
    const text = JSON.parse(await readFile(manifest, "utf8"));
    await writeFile(manifest, JSON.stringify({ ...text, optionalInjects: [...(text.optionalInjects ?? []), "session.projection"] }, null, 2));
    // Batch 3 wiring: a projection id the Agent brings after the first live Session is allowed (it reaches the Sessions opened from then on),
    // so the commit check no longer stops it early. A clash with an existing id is refused where the ids are registered, with the reason.
    await commitFiles(record);
    const submitted = await t.edits.submit("proj", "加投影", {}, {}, { sessionId: "sx" });
    expect(submitted.application).toBe("applied");
    expect(submitted.failures ?? []).toEqual([]);
    expect(t.approvals).toHaveLength(1);
  }, 60_000);

  it("a coordinator Session does not evolve in the first version", async () => {
    const t = await world({ owners: { sc: { kind: "coordinator" } } });
    await expect(t.edits.start({ name: "no", purpose: "改", sessionId: "sc" })).rejects.toThrow(COORDINATOR_NO_EVOLUTION);
  }, 60_000);
});

describe("growth: a base Session's edit grows a new Agent", () => {
  it("approval creates a local Agent with the reserved id and hands the Session over; the base stays as it was", async () => {
    const t = await world({ loaded: ["main"] });
    await copyFor(t.edits, "sb", "my-read", "my-read");
    const result = await t.edits.submit("my-read", "改一行", {}, {}, { sessionId: "sb" });
    expect(result.application).toBe("applied");
    expect(t.agents.created).toHaveLength(1);
    const made = t.agents.created[0]!;
    expect(made).toMatchObject({ scope: "session", sessionId: "sb", agentId: expect.stringMatching(/^agt_/) });
    expect(t.agents.adopted).toEqual([["sb", made.agentId]]);
    expect(t.approvals[0]!.agent).toMatchObject({ id: made.agentId, isNew: true });
    expect(await bundlesOf(t.dataRoot, made.agentId)).toEqual(["my-read"]);
    expect(await bundlesOf(t.dataRoot)).toEqual([]);
    expect(t.multi.applied).toEqual([]);
    expect(await runGit(t.repo, ["show", "main:harness.yml"]).then(r => r.stdout)).not.toContain("my-read");
    // The Session's later edits now go to the new Agent.
    expect(await t.edits.evolutionHistory({ agentId: made.agentId })).toHaveLength(1);
  }, 90_000);

  it("harness_inspect in a base Session lists that Session's own growth edit, and not another Session's", async () => {
    const t = await world({ loaded: ["main"] });
    await copyFor(t.edits, "sb", "my-read", "my-read");
    const mine = await t.edits.inspect({ query: "edits" }, { sessionId: "sb" });
    expect(mine).toMatchObject({ query: "edits", edits: [expect.objectContaining({ name: "my-read" })] });
    const others = await t.edits.inspect({ query: "edits" }, { sessionId: "sb-other" });
    expect(others).toMatchObject({ query: "edits", edits: [] });
    const overview = await t.edits.inspect({}, { sessionId: "sb" });
    expect(overview).toMatchObject({ query: "overview", edits: [expect.objectContaining({ name: "my-read" })] });
  }, 60_000);

  it("a rejection creates nothing", async () => {
    const t = await world({ loaded: ["main"], approve: async () => ({ approved: false, reason: "先不要" }) });
    await copyFor(t.edits, "sb", "my-read", "my-read");
    const result = await t.edits.submit("my-read", "改一行", {}, {}, { sessionId: "sb" });
    expect(result.application).toBe("rejected");
    expect(t.agents.created).toEqual([]);
    expect(t.agents.adopted).toEqual([]);
    expect(await bundlesOf(t.dataRoot)).toEqual([]);
  }, 90_000);
});

describe("the Harness engineer's proposals", () => {
  const EVIDENCE = [{ text: "读文件总是读到旧内容", sessionId: "s-9" }];
  /** An engineer Session works for the Agent in its run marker (`<run>@<agent>`), or for ordinary Sessions without one. */
  const engineerFor = (sessionId: string) => sessionId === "engineer-x" ? { kind: "passive" as const, runId: "run-1", agentId: X } : sessionId.startsWith("engineer") ? { kind: "passive" as const, runId: "run-1" } : undefined;
  const reaches = (edits: T["edits"], name: string, status: string) => new Promise<void>(resolve => { const stop = edits.subscribe(change => { if (change.name === name && change.status === status) { stop(); resolve(); } }); });

  async function proposed(t: Awaited<ReturnType<typeof world>>, sessionId: string, name: string, bundle: string) {
    const edits = t.another({ harness: t.multi.harness, agents: t.agents.port, triggerOf: engineerFor });
    await edits.open();
    const record = await copyFor(edits, sessionId, name, bundle);
    // The status changes carry the repository-wide key (an Agent's tag in front of the name it chose).
    const done = reaches(edits, record.name, "pending-review");
    await edits.submit(name, `改 ${name}`, {}, { reason: "读文件不对", evidence: EVIDENCE }, { sessionId });
    await done;
    return edits;
  }

  it("an ordinary-Session proposal that is approved creates a global Agent with the name the user gave", async () => {
    const t = await world({ loaded: ["main"] });
    const edits = await proposed(t, "engineer-1", "weather", "weather-read");
    // The page shows that approving creates an Agent.
    const [row] = await edits.evolutionEdits();
    expect(row).toMatchObject({ createsAgent: true });
    expect(t.agents.created).toEqual([]);
    const result = await edits.decide(row!.id, "approve", undefined, "天气助手");
    expect(result).toMatchObject({ outcome: "approved", applied: true });
    expect(t.agents.created).toEqual([expect.objectContaining({ name: "天气助手", scope: "global", agentId: expect.stringMatching(/^agt_/) })]);
    // The engineer's Session is not handed over to the new Agent.
    expect(t.agents.adopted).toEqual([]);
    const agentId = t.agents.created[0]!.agentId;
    expect(await bundlesOf(t.dataRoot, agentId)).toEqual(["weather-read"]);
    expect(await bundlesOf(t.dataRoot)).toEqual([]);
  }, 90_000);

  it("a rejected ordinary-Session proposal creates nothing", async () => {
    const t = await world({ loaded: ["main"] });
    const edits = await proposed(t, "engineer-1", "weather", "weather-read");
    const [row] = await edits.evolutionEdits();
    expect(await edits.decide(row!.id, "reject", "不需要")).toEqual({ outcome: "rejected" });
    expect(t.agents.created).toEqual([]);
  }, 90_000);

  it("a proposal for an Agent changes that Agent only, and its rows carry the Agent", async () => {
    const t = await world({ loaded: ["main", X, Y] });
    const edits = await proposed(t, "engineer-x", "tune", "x-read");
    expect(await edits.evolutionEdits({ agentId: Y })).toEqual([]);
    const rows = await edits.evolutionEdits({ agentId: X });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agentId: X });
    expect(rows[0]!.createsAgent).toBeUndefined();
    expect((await edits.decide(rows[0]!.id, "approve")).outcome).toBe("approved");
    expect(t.agents.created).toEqual([]);
    expect(await bundlesOf(t.dataRoot, X)).toEqual(["x-read"]);
    expect(await bundlesOf(t.dataRoot, Y)).toEqual([]);
    expect(t.multi.applied.map(item => item.id)).toEqual([X]);
  }, 90_000);
});
