import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvedStatePath, markTrying, readApprovedState, writeApprovedState } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { defineBuiltinPluginManifest, inspectCordisAdmission, publishPluginArtifact } from "@actspace/cordis-adapter";
import { commitWorktree, editsDir, ensureRepo, mergeEdit, headOf, harnessPaths, history, readEdit, runGit, startEdit, writeEdit } from "@actspace/harness-repo";
import { BUILD_INFO_FILE, hostDigest } from "@actspace/plugin-manager";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { harnessArtifactRoot } from "../profiles/host-selection.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest } from "./boot.js";
import { createRuntimeHostServices } from "./host-services.js";
import { deliverRestartNotices, launchApprovedReadOnly, launchWithFallback, type LaunchAttempt } from "./launch.js";
import { getService } from "@actspace/cordis-adapter";
import { MainAgentInbox } from "@actspace/agent";
import { HARNESS_EVALUATION_SERVICE } from "@actspace/harness-evaluation";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import type { BootedRuntimeProfile } from "./boot.js";
import { RuntimeProfileConflictError } from "./errors.js";

const temps: string[] = [];
afterEach(async () => { resetRuntimeProcessGuardForTest(); await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function temp(prefix: string): Promise<string> { const dir = await mkdtemp(join(tmpdir(), prefix)); temps.push(dir); return dir; }

const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };

async function boot(dataRoot: string, attempt: LaunchAttempt, cleanup?: () => Promise<void>) {
  const composition = createProfileComposition(RUNTIME_PROFILE_IDS.headless, host);
  const env = { workspaceRoot: dataRoot, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const ports = Object.fromEntries(["web-tools", "image-generation", "image-inspection"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}) }]));
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition, harnessStats: false, disposePlugins: cleanup,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: dataRoot, toolEnvironment: env, services: {
      ...ports, "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async () => { throw new Error("No model calls in this test."); } } }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: { ...attempt.launch, sharedModules: undefined }, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
  });
}

/**
 * A Harness repository at `approved`, and an edit `my-chat` waiting for a restart: its branch has one commit, and its
 * selection replaces the english-learning Host row (a Host-only row; side-chat now lives in each Harness) with a copy whose `apply` runs `body`.
 */
async function pendingEdit(body: string, side: "host" | "harness" = "host") {
  const dataRoot = await temp("actspace-launch-data-");
  // The Session that submitted the edit, left by an earlier run.
  const earlier = await boot(dataRoot, { launch: { level: "builtin", refreshed: true } });
  await getService(earlier.context, SESSION_RUNTIME_SERVICE)!.create("session-1");
  await earlier.shutdown();
  resetRuntimeProcessGuardForTest();
  const { head: approved } = await ensureRepo(dataRoot);
  const { record } = await startEdit(dataRoot, { name: "my-chat", purpose: "换一个侧边对话", sessionId: "session-1" });
  await mkdir(join(record.worktree, "bundles/my-chat"), { recursive: true });
  await writeFile(join(record.worktree, "bundles/my-chat/note.md"), "侧边对话换成自己的版本\n");
  const committed = await commitWorktree(record, "换一个侧边对话");
  expect(committed.status).toBe("committed");
  await writeEdit(dataRoot, { ...record, status: side === "harness" ? "pending-idle" : "pending-restart", pendingMerge: { kind: "修改", bundle: "my-chat", summary: "换一个侧边对话", changes: ["替换 Host 插件 english-learning"], verification: ["检查通过", "构建成功", "重启后生效"] } });

  const source = join(dataRoot, "source");
  await mkdir(join(source, "plugins/side-chat"), { recursive: true });
  await writeFile(join(source, "plugins/side-chat/plugin.js"), `export const name = "custom-side-chat";\nexport const inject = ${JSON.stringify(side === "host" ? ["session.runtime"] : [])};\nexport function apply() { ${body} }\n`);
  await writeFile(join(source, BUILD_INFO_FILE), JSON.stringify({ schemaVersion: 1, bundle: "my-chat", version: "0.1.0", hostDigest: hostDigest([]) }));
  const plugin = defineBuiltinPluginManifest({ pluginId: "custom.my-chat", version: "0.1.0", name: "my-chat", entry: { entryId: "custom.my-chat.side-chat", behavior: "./plugins/side-chat/plugin.js", required: false }, host: { required: [], optional: [] }, frontend: null, injects: side === "host" ? ["session.runtime"] : [], contributions: { services: [], tools: [], prompts: [], events: [] } });
  plugin.behaviors[0]!.contracts = { services: { provides: [], requires: side === "host" ? [{ id: "session.runtime", version: 1 }] : [] }, events: { provides: [], requires: [] } };
  const artifact = await publishPluginArtifact({ sourceRoot: source, artifactRoot: harnessArtifactRoot(dataRoot), plugin, files: ["plugins/side-chat/plugin.js", BUILD_INFO_FILE] });
  const hostPatch: Patch = { id: "custom-bundles-host", provenance: "harness-repo", operations: [{ id: "my-chat#1", kind: "replace", target: "english-learning", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" }] };
  const branchHead = (await headOf(harnessPaths(dataRoot).repo, record.branch))!;
  await writeApprovedState(dataRoot, {
    schemaVersion: 1, fallbacks: [],
    approved: { commit: approved, hostDigest: hostDigest([]), bundles: {}, hostEntries: [] },
    pending: { commit: branchHead, hostDigest: hostDigest([]), bundles: { "my-chat": artifact.artifactId }, hostEntries: side === "host" ? ["english-learning"] : [], ...(side === "host" ? { hostPatch } : { harnessPatch: { id: "custom-bundles", provenance: "harness-repo", operations: [{ id: "my-chat#1", kind: "insert" as const, entry: { entryId: "my-idle-entry", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" } }] } }), edit: "my-chat" },
  });
  return { dataRoot, approved, branchHead, artifact, record };
}

/** Restart results the Session's inbox holds. */
async function inbox(profile: BootedRuntimeProfile) {
  const sessions = getService(profile.context, SESSION_RUNTIME_SERVICE)!;
  const session = sessions.getOpen("session-1") ?? await sessions.resume("session-1");
  return new MainAgentInbox(session).pending().map(item => ({ content: item.content, notice: item.notice }));
}

describe("launchWithFallback", () => {
  it("a pending edit that starts is merged into main and promoted; its result is queued for the Session", async () => {
    const t = await pendingEdit("");
    const attempts: LaunchAttempt[] = [];
    const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async attempt => { attempts.push(attempt); return boot(t.dataRoot, attempt); }, started: deliverRestartNotices });
    try {
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.hostSelection?.artifacts.map(item => item.artifactId)).toEqual([t.artifact.artifactId]);
      const main = await headOf(harnessPaths(t.dataRoot).repo);
      expect(main).not.toBe(t.approved);
      expect(result).toMatchObject({ level: "pending", commit: main, fallbacks: [], pending: { status: "applied", edit: "my-chat", commit: main } });
      const state = await readApprovedState(t.dataRoot);
      expect(state.pending).toBeUndefined();
      expect(state.trying).toBeUndefined();
      expect(state.approved).toMatchObject({ commit: main, bundles: { "my-chat": t.artifact.artifactId } });
      expect(state.notices).toBeUndefined();
      expect(await inbox(result.value)).toEqual([{ content: expect.stringContaining("已经生效"), notice: { taskId: "my-chat", kind: "plugin-edit", title: "插件修改 my-chat", status: "applied" } }]);
      expect((await history(t.dataRoot, 1)).commits[0]!.fields).toMatchObject({ bundle: "my-chat", verification: ["检查通过", "构建成功", "重启后生效", "重启后加载成功"] });
      expect(await readEdit(t.dataRoot, "my-chat")).toBeUndefined();
    } finally { await result.value.shutdown(); }
  }, 60_000);

  it("a pending edit whose plugin throws falls back to approved; the edit is restart-failed with a safe diagnostic", async () => {
    const t = await pendingEdit('throw new Error("custom side chat failed to start");');
    const levels: string[] = [];
    const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async attempt => { levels.push(attempt.launch.level); return boot(t.dataRoot, attempt); } });
    try {
      expect(levels).toEqual(["pending", "approved"]);
      expect(result).toMatchObject({ level: "approved", commit: t.approved, pending: { status: "restart-failed", edit: "my-chat" } });
      expect(result.fallbacks).toEqual([expect.objectContaining({ scope: "host", commit: t.branchHead, failure: expect.objectContaining({ message: expect.stringContaining("插件组合启动失败") }) })]);
      expect(await headOf(harnessPaths(t.dataRoot).repo)).toBe(t.approved);
      const state = await readApprovedState(t.dataRoot);
      expect(state.pending).toBeUndefined();
      expect(state.approved?.commit).toBe(t.approved);
      expect(state.lastGood?.commit).toBe(t.approved);
      // Queued before the approved start, so the Agent runtime wrote it while it initialized.
      expect(state.notices).toBeUndefined();
      expect(await inbox(result.value)).toEqual([{ content: expect.stringContaining("插件组合启动失败"), notice: expect.objectContaining({ status: "restart-failed" }) }]);
      expect(await readEdit(t.dataRoot, "my-chat")).toMatchObject({ status: "restart-failed", failure: { stage: "restart-load", message: expect.stringContaining("插件组合启动失败") } });
      expect(JSON.stringify([state, await readEdit(t.dataRoot, "my-chat"), await inbox(result.value)])).not.toContain("custom side chat failed to start");
      expect(result.fallbacks[0]!.failure).not.toHaveProperty("stack");
    } finally { await result.value.shutdown(); }
  }, 60_000);

  it("every level failing ends at builtin; builtin failing throws; the settings switch starts builtin at once", async () => {
    const t = await pendingEdit("");
    const levels: string[] = [];
    await expect(launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async attempt => { levels.push(attempt.launch.level); throw new Error(`level ${attempt.launch.level} broken`); } })).rejects.toThrow("level builtin broken");
    expect(levels).toEqual(["pending", "approved", "builtin"]);
    const state = await readApprovedState(t.dataRoot);
    expect(state.fallbacks.map(item => item.commit)).toEqual([t.branchHead, t.approved]);
    for (const record of state.fallbacks) {
      expect(record.failure).toEqual({ message: "插件组合启动失败，请检查最近的插件修改。" });
    }
    const saved = await readFile(approvedStatePath(t.dataRoot), "utf8");
    expect(saved).not.toContain("level pending broken");
    expect(saved).not.toContain("level approved broken");
    expect(state.trying).toBeUndefined();

    const switched: string[] = [];
    await writeApprovedState(t.dataRoot, { ...state, approved: { commit: t.approved, hostDigest: hostDigest([]), bundles: {}, hostEntries: [] } });
    const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: true, sharedModules: async () => [],
      boot: async attempt => { switched.push(attempt.launch.level); return "started"; } });
    expect(switched).toEqual(["builtin"]);
    expect(result).toEqual({ value: "started", level: "builtin", fallbacks: [] });
  }, 60_000);
  it("reports this start's fallbacks even when the list already holds 20 records", async () => {
    const t = await pendingEdit('throw new Error("custom side chat failed to start");');
    const state = await readApprovedState(t.dataRoot);
    const old = Array.from({ length: 20 }, (_, index) => ({ at: `old-${index}`, scope: "bundle" as const, bundle: "b", commit: "old", failure: { message: `old ${index}` } }));
    await writeApprovedState(t.dataRoot, { ...state, fallbacks: old });
    const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async attempt => { if (attempt.launch.level === "pending") throw new Error("pending broken"); return "started"; } });
    expect(result.level).toBe("approved");
    expect(result.fallbacks).toEqual([expect.objectContaining({ scope: "host", commit: t.branchHead, failure: expect.objectContaining({ message: "插件组合启动失败，请检查最近的插件修改。" }) })]);
    expect((await readApprovedState(t.dataRoot)).fallbacks).toHaveLength(20);
  }, 60_000);

  it("a pending edit that crashed the process last time is not tried again: the edit is restart-failed, recorded once", async () => {
    const t = await pendingEdit("");
    await markTrying(t.dataRoot, t.branchHead);
    const levels: string[] = [];
    const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async attempt => { levels.push(attempt.launch.level); return "started"; } });
    expect(levels).toEqual(["approved"]);
    expect(result).toMatchObject({ level: "approved", commit: t.approved, pending: { status: "restart-failed", edit: "my-chat" } });
    expect(result.fallbacks).toEqual([expect.objectContaining({ scope: "host", commit: t.branchHead, failure: expect.objectContaining({ message: expect.stringContaining("中途退出") }) })]);
    const state = await readApprovedState(t.dataRoot);
    expect(state).toMatchObject({ crashed: [t.branchHead], lastGood: { commit: t.approved } });
    expect(state.pending).toBeUndefined();
    expect(state.trying).toBeUndefined();
    expect(await readEdit(t.dataRoot, "my-chat")).toMatchObject({ status: "restart-failed", failure: { stage: "restart-load", message: expect.stringContaining("中途退出") } });
  }, 60_000);

  it.each([false, true])("does not retry when startup and cleanup both fail (readOnly=%s)", async readOnly => {
    const t = await pendingEdit('throw new Error("custom failure");');
    const state = await readApprovedState(t.dataRoot);
    if (readOnly) await writeApprovedState(t.dataRoot, { ...state, approved: state.pending! });
    const levels: string[] = [];
    const cleanup = new Error("dispose failed");
    const attempt = async (choice: LaunchAttempt) => {
      levels.push(choice.launch.level);
      if (levels.length > 1) throw Error("unsafe retry");
      return boot(t.dataRoot, choice, async () => { throw cleanup; });
    };
    const run = readOnly
      ? launchApprovedReadOnly({dataRoot:t.dataRoot, boot:attempt, onSkip() {}})
      : launchWithFallback({dataRoot:t.dataRoot, customDisabled:false, sharedModules:async () => [], boot:attempt});
    await expect(run).rejects.toMatchObject({name:"StartupCleanupError", errors:expect.arrayContaining([cleanup])});
    expect(levels).toEqual([readOnly ? "approved" : "pending"]);
    await expect(boot(t.dataRoot, {launch:{level:"builtin", refreshed:true}})).rejects.toBeInstanceOf(RuntimeProfileConflictError);
  }, 60_000);

  it("another runtime in the process is not the selection's failure: the trying mark is cleared and the error thrown", async () => {
    const t = await pendingEdit("");
    await expect(launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [],
      boot: async () => { throw new RuntimeProfileConflictError(); } })).rejects.toBeInstanceOf(RuntimeProfileConflictError);
    const state = await readApprovedState(t.dataRoot);
    expect(state.trying).toBeUndefined();
    expect(state.pending?.commit).toBe(t.branchHead);
    expect(state.fallbacks).toEqual([]);
  }, 60_000);

  it("an unreadable state file still starts builtin; a corrupt one is moved aside and recorded", async () => {
    const dataRoot = await temp("actspace-launch-corrupt-");
    await mkdir(join(dataRoot, "harness", "state"), { recursive: true });
    await writeFile(approvedStatePath(dataRoot), "[]", "utf8");
    const result = await launchWithFallback({ dataRoot, customDisabled: false, sharedModules: async () => [], boot: async attempt => attempt.launch.level });
    expect(result).toMatchObject({ value: "builtin", level: "builtin", fallbacks: [expect.objectContaining({ failure: { message: expect.stringContaining("unknown shape") } })] });
  }, 60_000);

  it("leaves the existing root selection and files in place across restarts", async () => {
    const dataRoot = await temp("actspace-launch-migrate-");
    const { repo } = harnessPaths(dataRoot);
    await ensureRepo(dataRoot);
    await writeFile(join(repo, "harness.yml"), "bundles:\n  - old\noverrides: []\n");
    await runGit(repo, ["add", "-A"]);
    await runGit(repo, ["commit", "-m", "升级前的修改"]);
    const old = { commit: (await headOf(repo))!, hostDigest: hostDigest([]), bundles: {}, hostEntries: [] };
    await writeApprovedState(dataRoot, { schemaVersion: 1, approved: old, lastGood: old, fallbacks: [] });
    const levels: string[] = [];
    const run = () => launchWithFallback({ dataRoot, customDisabled: false, sharedModules: async () => [], boot: async attempt => { levels.push(attempt.launch.level); return "started"; } });
    await run();
    await run();
    expect(levels).toEqual(["approved", "approved"]);
    expect(await headOf(repo)).toBe(old.commit);
    expect((await readApprovedState(dataRoot)).approved).toEqual(old);
    expect(await readFile(join(repo, "harness.yml"), "utf8")).toBe("bundles:\n  - old\noverrides: []\n");
    for (const file of [join(harnessPaths(dataRoot).home, "agent-migration.json"), join(dataRoot, "agents")]) {
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    }
  }, 60_000);
});


it.each(["missing artifact", "apply error"])("read-only approved launch skips a Host bundle with %s without changing desktop state", async reason => {
  const t = await pendingEdit('throw new Error("custom side chat failed to start");');
  const state = await readApprovedState(t.dataRoot);
  const { edit: _edit, ...approved } = state.pending!;
  await writeApprovedState(t.dataRoot, { ...state, approved });
  if (reason === "missing artifact") await rm(t.artifact.root, { recursive: true, force: true });
  const bytes = await readFile(approvedStatePath(t.dataRoot), "utf8");
  const skipped: string[] = [];
  const result = await launchApprovedReadOnly({ dataRoot: t.dataRoot, boot: attempt => boot(t.dataRoot, attempt), onSkip: name => { skipped.push(name); } });
  try {
    expect(skipped).toEqual(["my-chat"]);
    expect(await readFile(approvedStatePath(t.dataRoot), "utf8")).toBe(bytes);
    expect(result.context.get!("harness.control")).toBeDefined();
  } finally { await result.shutdown(); }
}, 60_000);


it("adopts the running revision once when startup takes over an interrupted idle approval", async () => {
  const { dataRoot, branchHead } = await pendingEdit("", "harness");
  const state = await readApprovedState(dataRoot);
  const { edit, ...selection } = state.pending!;
  const record = { ...(await readEdit(dataRoot, edit))!, submittedCommit: branchHead, trigger: { kind: "passive" as const, runId: "run" } };
  // The merge succeeded, but saving the approved selection failed. Retry is waiting for idle.
  const journal = join(editsDir(dataRoot), edit + ".apply.json");
  const merged = await mergeEdit(dataRoot, record, record.pendingMerge!, {
    journal: async (commit, trial) => writeFile(journal, JSON.stringify({
      record, selection, commit, before: trial.main, previous: state.approved, effective: "idle", at: new Date().toISOString(), baseline: "main@99",
    })),
  });
  if (merged.status !== "merged") throw new Error(JSON.stringify(merged));
  await writeEdit(dataRoot, { ...record, pendingMain: merged.commit });
  await writeApprovedState(dataRoot, { ...state, pending: { ...state.pending!, commit: merged.commit } });
  const adoptBaseline = vi.fn(async () => {});
  const result = await launchWithFallback({ dataRoot, customDisabled: false, sharedModules: async () => [], started: deliverRestartNotices,
    boot: async attempt => {
      const profile = await boot(dataRoot, attempt);
      const evaluation = getService(profile.context, HARNESS_EVALUATION_SERVICE);
      if (evaluation) vi.spyOn(evaluation, "adoptBaseline").mockImplementation(adoptBaseline);
      else profile.context.provide!(HARNESS_EVALUATION_SERVICE.id, { adoptBaseline });
      return profile;
    },
  });
  try {
    expect(result).toMatchObject({ level: "pending", pending: { status: "applied", commit: merged.commit } });
    const runtime = getService(result.value.context, AGENT_RUNTIME_SERVICE)!;
    const revision = runtime.harnesses.inspect("main").current!.revision;
    expect(revision).not.toBe(99);
    expect(await (await runtime.pluginEdits()).finishPending(undefined, { ok: true })).toEqual({ status: "none" });
    expect(adoptBaseline.mock.calls).toEqual([[{ editName: edit, version: "main@" + revision }]]);
    expect(await headOf(harnessPaths(dataRoot).repo)).toBe(merged.commit);
    expect(await readEdit(dataRoot, edit)).toBeUndefined();
    await expect(readFile(journal)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await result.value.shutdown(); }
}, 60_000);

it.each([false, true])("loads a pending-idle Harness after exit and finalizes its actual result (throws=%s)", async fails => {
  const t = await pendingEdit(fails ? 'throw new Error("idle startup failed");' : "", "harness");
  const levels: string[] = [];
  const result = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, sharedModules: async () => [], boot: async attempt => { levels.push(attempt.launch.level); return boot(t.dataRoot, attempt); }, started: deliverRestartNotices });
  try {
    expect(levels).toEqual(fails ? ["pending", "approved"] : ["pending"]);
    expect(result.pending?.status).toBe(fails ? "restart-failed" : "applied");
    expect((await readApprovedState(t.dataRoot)).pending).toBeUndefined();
    expect(await inbox(result.value)).toEqual([expect.objectContaining({ notice: expect.objectContaining({ status: fails ? "restart-failed" : "applied" }) })]);
    if (fails) expect(await readEdit(t.dataRoot, "my-chat")).toMatchObject({ status: "restart-failed", failure: { message: expect.stringContaining("插件组合启动失败") } });
  } finally { await result.value.shutdown(); }
}, 60_000);

it("omits a disabled bundle before loading artifacts and preserves the approved selection for rollback", async () => {
  const dataRoot = await temp("disabled-bundle-");
  const approved = { commit: "a".repeat(40), hostDigest: hostDigest([]), bundles: { broken: "b".repeat(64) }, hostEntries: [] };
  await writeApprovedState(dataRoot, { schemaVersion: 1, fallbacks: [], approved });
  const result = await launchWithFallback({
    dataRoot, customDisabled: false, disabledBundles: ["broken"],
    sharedModules: async () => [], boot: async attempt => attempt.launch.selection?.bundles,
  });
  expect(result.level).toBe("approved");
  expect(result.value).toEqual({});
  expect((await readApprovedState(dataRoot)).approved?.bundles).toEqual(approved.bundles);
});
