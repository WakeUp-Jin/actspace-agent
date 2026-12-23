import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getLeasedService, getService, inspectCordisAdmission } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { buildBundle, checkImports, checkTypes, hostDigest, readBundleSources, type PluginEdits } from "@actspace/plugin-manager";
import { runGit, checkComposition, readWorktree, resolveComposition } from "@actspace/harness-repo";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { PLUGIN_CATALOG } from "../plugin-catalog.js";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { launchWithFallback, type LaunchAttempt, type LaunchResult } from "../startup/launch.js";
import { builtinEntriesOf, createPluginEdits } from "./plugin-edits-host.js";
import { pluginTypesRoot } from "./plugin-paths.js";

/**
 * Plan T3.12: every entry of the default Harness, copied into a bundle without changing a line, checks, builds,
 * applies and behaves exactly like the built-in one. A failure here is a coupling to fix (plan P1), never an entry
 * to leave out.
 */
const HARNESS_ENTRIES = PLUGIN_CATALOG.filter(entry => entry.loaders.includes("harness")).map(entry => entry.id);

/** Every capability a Harness entry asks for (`browser` included), so no entry is left off and its copy is really loaded. */
const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process", "browser", "computer-use"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "roundtrip" };

/** The scripted turn: read a file, run a command, write a todo, then answer. Requests without tools (titles, reviews) get a short text. */
function scriptedAdapter() {
  const steps = [
    { name: "read_file", arguments: { path: "note.txt" } },
    process.platform === "win32"
      ? { name: "pwsh", arguments: { command: "Write-Output roundtrip", intent: "往返测试" } }
      : { name: "bash", arguments: { command: "printf roundtrip", intent: "往返测试" } },
    { name: "todo_write", arguments: { todos: [{ content: "核对往返结果", status: "pending" }] } },
  ];
  return {
    adapterVersion: "roundtrip",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      if (!input.request.tools.some(tool => tool.name === "read_file")) {
        yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "ok" }] };
        return;
      }
      const messages = input.request.messages;
      const done = messages.slice(messages.findLastIndex(message => message.role === "user" && message.content === "读 note.txt，跑一条命令，记一条待办。") + 1).filter(message => message.role === "tool").length;
      const step = steps[done];
      yield step
        ? { type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: `call-${messages.filter(message => message.role === "tool").length}`, name: step.name, arguments: JSON.stringify(step.arguments) }] }
        : { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "完成" }] };
    })(),
  };
}

type Fixture = { dataRoot: string; workspace: string; launched: LaunchResult<BootedRuntimeProfile>; edits: PluginEdits };

async function boot(dataRoot: string, workspace: string, attempt: LaunchAttempt): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  const approvalBroker = { requestApproval: async (request: { requestId: string }) => ({ requestId: request.requestId, kind: "once" as const, decidedAt: new Date().toISOString() }) };
  const env = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, approvalBroker, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      "host.approval": approvalBroker,
      ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "tmp"), model: "test", readArtifact }),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: scriptedAdapter() }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
    // Entries that are off by default (the external-CLI subagents) are switched on: a copy of an entry that is off never loads.
    disabledPlugins: [],
  });
}

async function launch(t: Pick<Fixture, "dataRoot" | "workspace">): Promise<Fixture> {
  resetRuntimeProcessGuardForTest();
  const launched = await launchWithFallback({ dataRoot: t.dataRoot, customDisabled: false, boot: attempt => boot(t.dataRoot, t.workspace, attempt) });
  const edits = createPluginEdits(getService(launched.value.context, AGENT_RUNTIME_SERVICE)!, { approve: async () => ({ approved: true }) });
  await edits.open();
  return { ...t, launched, edits };
}

/** Drops what differs between two identical runs: ids, times, durations, sequence and Harness revision numbers and commit ids, the Session id and per-Harness UUIDs in paths. */
function normalize(value: unknown, sessionId: string): unknown {
  if (typeof value === "string") return value.replaceAll(sessionId, "<session>").replace(/\b\d+ms\b/g, "<n>ms").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
  if (Array.isArray(value)) return value.map(item => normalize(item, sessionId));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/(^id$|Id$|At$|^at$|^timestamp$|^time$|Ms$|^seq$|Seq$|^digest$|Digest$|^revision$|^commit$)/.test(key)).map(([key, item]) => [key, normalize(item, sessionId)]));
}

let turns = 0;
/** What the running `main` Harness offers, and what one scripted turn records. */
async function observe(t: Fixture, sessionId: string, create = true) {
  const runtime = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!;
  const sessions = getService(t.launched.value.context, SESSION_RUNTIME_SERVICE)!;
  const lease = await runtime.harnesses.acquire("main");
  let tools: unknown[]; let services: string[];
  try {
    tools = [...getLeasedService(lease, TOOL_RUNTIME_SERVICE)!.registry.listDefinitions()].map(({ pluginId: _pluginId, ...definition }) => definition).sort((a, b) => a.name.localeCompare(b.name));
    const composition = runtime.harnesses.inspect("main").current!.description.composition;
    const provided = new Set(composition.entries.filter(entry => entry.enabled && entry.state !== "skipped").flatMap(entry => entry.provides));
    services = [...provided].filter(name => lease.getService(name) !== undefined).sort();
  } finally { await lease.release(); }
  if (create) await sessions.create(sessionId, t.workspace, "agent");
  const offset = (await sessions.inspectEvents(sessionId)).length;
  const outcome = await runtime.runs.run(sessionId, { content: "读 note.txt，跑一条命令，记一条待办。", model: "test" });
  const events = (await sessions.inspectEvents(sessionId)).slice(offset).map(event => normalize({ type: event.type, data: event.data }, sessionId));
  return { outcome: outcome.outcome, tools, services, events };
}

/** The scripted run releases its lease before resolving; poll outside either control gate. */
async function waitForIdle(t: Fixture) {
  const harnesses = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!.harnesses;
  await expect.poll(() => harnesses.inspect("main").instances.reduce((sum, instance) => sum + instance.users, 0)).toBe(0);
}

describe("Harness plugin idle in-place roundtrip (design V1-05 §10)", () => {
  let t: Fixture;
  let baseline: { first: Awaited<ReturnType<typeof observe>>; continued: Awaited<ReturnType<typeof observe>> };
  beforeAll(async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "actspace-roundtrip-data-"));
    const workspace = join(dataRoot, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "note.txt"), "往返测试的文件\n");
    t = await launch({ dataRoot, workspace });
    expect(HARNESS_ENTRIES).toContain("context-files");
    const builtin = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!.harnesses.inspect("main").current!.description.composition;
    expect(builtin.entries.filter(entry => HARNESS_ENTRIES.includes(entry.entryId) && !(entry.enabled && entry.state !== "skipped")).map(entry => entry.entryId)).toEqual([]);
    const first = await observe(t, "baseline");
    const continued = await observe(t, "baseline", false);
    expect(first.outcome, JSON.stringify(first.events)).toBe("completed");
    expect(continued.outcome, JSON.stringify(continued.events)).toBe("completed");
    for (const turn of [first, continued]) expect(turn.events.filter(event => (event as { type: string }).type === "tool/result")).toHaveLength(3);
    baseline = { first, continued };
  }, 120_000);
  afterAll(async () => {
    await t?.edits.close();
    await t?.launched.value.shutdown();
    resetRuntimeProcessGuardForTest();
    if (t) await rm(t.dataRoot, { recursive: true, force: true });
  });

  it.each(HARNESS_ENTRIES)("%s: idle in-place copy preserves S1 and S2", async id => {
    const bundle = `rt-${id}`;
    const sessionId = `s1-${++turns}`;
    expect(await observe(t, sessionId)).toEqual(baseline.first);
    await waitForIdle(t);
    const runtime = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!;
    const inputs = runtime.harnessInputs!;
    const before = runtime.harnesses.inspect("main");
    const { record, repo: mainRepo } = await t.edits.start({ name: bundle, purpose: `原样复制 ${id}`, sessionId });
    await runGit(mainRepo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
    await t.edits.copy({ name: bundle, copy: [id], bundle });
    try {
      // Deliberately bypass submit/classifyEffective: even kernel and self entries must use applyInPlace.
      const repo = await readWorktree(record.worktree);
      expect(repo.ok, JSON.stringify(repo)).toBe(true);
      if (!repo.ok) throw new Error(JSON.stringify(repo.failures));
      const root = join(record.worktree, "bundles", bundle);
      const prefix = `bundles/${bundle}/`;
      expect(checkImports(await readBundleSources(root, prefix), inputs.sharedModules.map(module => module.specifier), prefix)).toEqual([]);
      expect(await checkTypes(root, pluginTypesRoot(), prefix)).toEqual([]);
      const built = await buildBundle({ bundleRoot: root, sharedModules: inputs.sharedModules, artifactRoot: inputs.artifactRoot });
      expect(built.ok, JSON.stringify(built)).toBe(true);
      if (!built.ok) throw new Error(JSON.stringify(built.failures));
      const patches = resolveComposition({ builtin: builtinEntriesOf(), profile: repo.value.profile, bundles: repo.value.bundles, artifacts: new Map([[bundle, built.artifact]]) });
      expect(patches.ok, JSON.stringify(patches)).toBe(true);
      if (!patches.ok) throw new Error(JSON.stringify(patches.failures));
      const base = await inputs.builtin();
      const checked = checkComposition({ base: { composition: base.composition, artifacts: [...base.artifacts.values()] }, patches: patches.value, host: inputs.compatibility });
      expect(checked.ok, JSON.stringify(checked)).toBe(true);
      await waitForIdle(t);
      const applied = await runtime.harnesses.applyInPlace({ commit: record.branch, hostDigest: hostDigest(inputs.sharedModules), bundles: { [bundle]: built.artifact.artifactId }, hostEntries: [], harnessPatch: patches.value.harness }, { edit: bundle });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      const running = runtime.harnesses.inspect("main");
      expect(running.current!.generationId).toBe(before.current!.generationId);
      expect(running.current!.revision).toBe(before.current!.revision + 1);
      const entry = running.current!.description.composition.entries.find(item => item.entryId === id);
      expect(entry?.pluginId).toBe(`custom.${bundle}`);
      expect(entry && entry.enabled && entry.state !== "skipped", JSON.stringify(entry)).toBe(true);
      expect(await observe(t, sessionId, false)).toEqual(baseline.continued);
      expect(await observe(t, `s2-${turns}`)).toEqual(baseline.first);
    } finally {
      await waitForIdle(t);
      const restored = await runtime.harnesses.applyInPlace({ commit: "builtin", hostDigest: hostDigest(inputs.sharedModules), bundles: {}, hostEntries: [] }, { edit: `restore-${bundle}` });
      expect(restored.ok, JSON.stringify(restored)).toBe(true);
      await t.edits.discard(bundle, "往返验证结束");
    }
  }, 120_000);
});
