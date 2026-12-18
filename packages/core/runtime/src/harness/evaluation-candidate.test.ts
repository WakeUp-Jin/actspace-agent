import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readApprovedState } from "@actspace/boot";
import { getService, inspectCordisAdmission, type PluginArtifact } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import type { SelectionDescription } from "@actspace/harness-control";
import { buildBundle, hostDigest, type PluginEdits } from "@actspace/plugin-manager";
import { runGit, checkComposition, readWorktree, resolveComposition } from "@actspace/harness-repo";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { launchWithFallback, relocateForeignHarness, type LaunchAttempt } from "../startup/launch.js";
import { harnessArtifactRoot } from "../profiles/host-selection.js";
import { builtinEntriesOf, createPluginEdits, writeEvaluationVersions } from "./plugin-edits-host.js";
import type { PinnedHarness } from "./agent-host-port.js";

/**
 * Evaluation candidates (V2-02 §5): whatever the Harness engineer produces (modify a built-in plugin, add a new one, disable one) is written
 * as `candidate.selection.json`, and a fresh Host (the evaluation container's CLI) boots it pinned after relocating the artifacts.
 */
const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "evaluation-candidate" };

async function boot(dataRoot: string, workspace: string, extra: { attempt?: LaunchAttempt; pinned?: PinnedHarness }): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  const approvalBroker = { requestApproval: async (request: { requestId: string }) => ({ requestId: request.requestId, kind: "once" as const, decidedAt: new Date().toISOString() }) };
  const env = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, approvalBroker, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      "host.approval": approvalBroker,
      ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact }),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "none", dispatch: async () => { throw new Error("no model in this test"); } } }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    ...(extra.pinned ? { pinnedHarness: extra.pinned } : extra.attempt ? { launch: extra.attempt.launch, ...(extra.attempt.hostSelection ? { hostSelection: extra.attempt.hostSelection } : {}) } : {}),
    disabledPlugins: [],
  });
}

describe("evaluation candidate boots pinned in a fresh data root", () => {
  let dataRoot: string; let workspace: string;
  let launched: Awaited<ReturnType<typeof launchWithFallback<BootedRuntimeProfile>>>;
  let edits: PluginEdits;
  const cleanups: string[] = [];
  let stopped = false;
  // Each case gets its own Host: booting the pinned candidate needs the first one shut down (one runtime per process).
  beforeEach(async () => {
    stopped = false;
    resetRuntimeProcessGuardForTest();
    dataRoot = await mkdtemp(join(tmpdir(), "actspace-evalcand-data-"));
    workspace = join(dataRoot, "workspace");
    await mkdir(workspace, { recursive: true });
    cleanups.push(dataRoot);
    launched = await launchWithFallback({ dataRoot, customDisabled: false, boot: attempt => boot(dataRoot, workspace, { attempt }) });
    edits = createPluginEdits(getService(launched.value.context, AGENT_RUNTIME_SERVICE)!, { approve: async () => ({ approved: true }) });
    await edits.open();
  }, 120_000);
  afterEach(async () => {
    if (!stopped) { await edits?.close(); await launched?.value.shutdown(); }
    resetRuntimeProcessGuardForTest();
    for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  /** Starts an edit (optionally copying `plugin` into a bundle), lets `change` edit the worktree, builds the bundle and writes the candidate selection the way an evaluation does. */
  async function candidateFor(name: string, plugin: string | undefined, change: (worktree: string) => Promise<void>): Promise<SelectionDescription> {
    const runtime = getService(launched.value.context, AGENT_RUNTIME_SERVICE)!;
    const inputs = runtime.harnessInputs!;
    const { record, repo: mainRepo } = await edits.start({ name, purpose: `测试 ${name}`, sessionId: `s-${name}` });
    await runGit(mainRepo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
    if (plugin) await edits.copy({ name, copy: [plugin], bundle: name });
    await change(record.worktree);
    const repo = await readWorktree(record.worktree);
    if (!repo.ok) throw new Error(JSON.stringify(repo.failures));
    const artifacts = new Map<string, PluginArtifact>();
    for (const bundle of repo.value.bundles.keys()) {
      const built = await buildBundle({ bundleRoot: join(record.worktree, "bundles", bundle), sharedModules: inputs.sharedModules, artifactRoot: inputs.artifactRoot });
      if (!built.ok) throw new Error(JSON.stringify(built.failures));
      artifacts.set(bundle, built.artifact);
    }
    const patches = resolveComposition({ builtin: builtinEntriesOf(), profile: repo.value.profile, bundles: repo.value.bundles, artifacts });
    if (!patches.ok) throw new Error(JSON.stringify(patches.failures));
    const base = await inputs.builtin();
    const checked = checkComposition({ base: { composition: base.composition, artifacts: [...base.artifacts.values()] }, patches: patches.value, host: inputs.compatibility });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures));
    const bundles = Object.fromEntries([...artifacts].map(([bundle, artifact]) => [bundle, artifact.artifactId]));
    const versions = await writeEvaluationVersions(runtime, { editName: name, candidate: { commit: record.branch, hostDigest: hostDigest(inputs.sharedModules), bundles, hostEntries: [], harnessPatch: patches.value.harness } });
    return JSON.parse(await readFile(versions.candidate.selectionFile, "utf8")) as SelectionDescription;
  }

  /** What the evaluation container does: artifacts under its own data root, relocated, then a pinned boot. */
  async function bootPinned(description: SelectionDescription): Promise<{ mounted: SelectionDescription }> {
    const container = await mkdtemp(join(tmpdir(), "actspace-evalcand-container-"));
    cleanups.push(container);
    const artifactRoot = harnessArtifactRoot(container);
    await mkdir(artifactRoot, { recursive: true });
    await cp(harnessArtifactRoot(dataRoot), artifactRoot, { recursive: true });
    await edits.close();
    await launched.value.shutdown();
    stopped = true;
    resetRuntimeProcessGuardForTest();
    const relocated = await relocateForeignHarness({ description, artifactRoot, dataRoot: container });
    const profile = await boot(container, workspace, { pinned: { description: relocated } });
    try {
      const control = getService(profile.context, AGENT_RUNTIME_SERVICE)!.harnesses;
      return { mounted: control.inspect("main").current!.description };
    } finally { await profile.shutdown(); resetRuntimeProcessGuardForTest(); }
  }

  const entryOf = (description: SelectionDescription, entryId: string) => description.composition.entries.find(entry => entry.entryId === entryId);
  const prefix = (text: string) => async (file: string) => writeFile(file, `${text}\n${await readFile(file, "utf8")}`);

  it("modify: a copy of a built-in plugin replaces it", async () => {
    const description = await candidateFor("shell-copy", "shell-tools", worktree => prefix("// 评估候选")(join(worktree, "bundles/shell-copy/plugins/shell-tools/src/command-rules.ts")));
    expect(entryOf((await bootPinned(description)).mounted, "shell-tools")?.pluginId).toBe("custom.shell-copy");
  }, 180_000);

  it("uses an unloaded Agent's approved artifacts and separates selections by commit", async () => {
    const runtime = getService(launched.value.context, AGENT_RUNTIME_SERVICE)!;
    const agentId = "agt_unloaded";
    const name = "my-read";
    const { record, repo } = await edits.start({ name, agentId, purpose: "独立版本", sessionId: "test" });
    await runGit(repo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
    await edits.copy({ name, copy: ["filesystem-read"], bundle: name }, { agentId });
    await runGit(record.worktree, ["add", "-A"]);
    await runGit(record.worktree, ["commit", "-m", "独立版本"]);
    expect(await edits.submit(name, "独立版本", {}, {}, { agentId })).toMatchObject({ application: "applied" });
    const approved = (await readApprovedState(dataRoot, agentId)).approved!;
    expect(runtime.harnesses.inspect(agentId).current).toBeUndefined();
    const candidate = { commit: "one", hostDigest: approved.hostDigest, bundles: {}, hostEntries: [] };
    const first = await writeEvaluationVersions(runtime, { agentId, editName: name, candidate });
    const next = await writeEvaluationVersions(runtime, { agentId, editName: name, candidate: { ...candidate, commit: "two" } });
    expect(first.current.key).toBe(next.current.key);
    expect(first.candidate.key).toBe(agentId + "@1");
    expect(next.candidate.selectionFile).not.toBe(first.candidate.selectionFile);
    const baseline = JSON.parse(await readFile(first.current.selectionFile, "utf8")) as SelectionDescription;
    expect(baseline.artifactIds).toContain(approved.bundles[name]);
    expect(entryOf(baseline, "filesystem-read")?.pluginId).toBe("custom.my-read");
    expect(await edits.setBundleEnabled(name, false, { agentId })).toMatchObject({ application: "applied" });
    expect(runtime.harnesses.inspect(agentId).current).toBeUndefined();
    const disabled = await writeEvaluationVersions(runtime, { agentId, editName: name, candidate: { ...candidate, commit: "three" } });
    expect(disabled.current.key).not.toBe(first.current.key);
    expect(JSON.parse(await readFile(disabled.current.selectionFile, "utf8")).artifactIds).not.toContain(approved.bundles[name]);
  }, 180_000);

  it("new: an inserted plugin comes alongside the built-in ones", async () => {
    // A copy of shell-tools registered under a new entry id; the built-in one is turned off so the two do not clash on the `bash` tool.
    const description = await candidateFor("shell-extra", "shell-tools", async worktree => {
      const patch = join(worktree, "bundles/shell-extra/patch.yml");
      await writeFile(patch, "- insert:\n    id: shell-tools-extra\n    plugin: ./plugins/shell-tools\n- disable: shell-tools\n");
    });
    const mounted = (await bootPinned(description)).mounted;
    expect(entryOf(mounted, "shell-tools-extra")?.pluginId).toBe("custom.shell-extra");
    expect(entryOf(mounted, "shell-tools")).toMatchObject({ enabled: false });
  }, 180_000);

  it("disable: switching a whole built-in plugin off leaves its artifact out", async () => {
    const description = await candidateFor("quiet-search", undefined, worktree => writeFile(join(worktree, "harness.yml"), "bundles: []\noverrides:\n  - disable: filesystem-search\n"));
    const mounted = (await bootPinned(description)).mounted;
    expect(entryOf(mounted, "filesystem-search")).toMatchObject({ enabled: false });
  }, 180_000);
});
