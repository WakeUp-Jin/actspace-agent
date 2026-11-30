import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getLeasedService, getService, inspectCordisAdmission } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import type { PluginEdits } from "@actspace/plugin-manager";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { PLUGIN_CATALOG } from "../plugin-catalog.js";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { AGENT_RUNTIME_SERVICE, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest, type BootedRuntimeProfile } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";
import { launchWithFallback, type LaunchAttempt, type LaunchResult } from "../startup/launch.js";
import { createPluginEdits } from "./plugin-edits-host.js";

/**
 * Plan T3.12: every entry of the default Harness, copied into a bundle without changing a line, checks, builds,
 * applies and behaves exactly like the built-in one. A failure here is a coupling to fix (plan P1), never an entry
 * to leave out.
 */
const HARNESS_ENTRIES = PLUGIN_CATALOG.filter(entry => entry.loaders.includes("harness")).map(entry => entry.id);

/** Every capability a Harness entry asks for (`browser` included), so no entry is left off and its copy is really loaded. */
const host = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process", "browser"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "roundtrip" };

/** The scripted turn: read a file, run a command, write a todo, then answer. Requests without tools (titles, reviews) get a short text. */
function scriptedAdapter() {
  const steps = [
    { name: "read_file", arguments: { path: "note.txt" } },
    { name: "bash", arguments: { command: "printf roundtrip", intent: "往返测试" } },
    { name: "todo_write", arguments: { todos: [{ content: "核对往返结果", status: "pending" }] } },
  ];
  return {
    adapterVersion: "roundtrip",
    dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      if (!input.request.tools.some(tool => tool.name === "read_file")) {
        yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "ok" }] };
        return;
      }
      const done = input.request.messages.filter(message => message.role === "tool").length;
      const step = steps[done];
      yield step
        ? { type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: `call-${done}`, name: step.name, arguments: JSON.stringify(step.arguments) }] }
        : { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "完成" }] };
    })(),
  };
}

type Fixture = { dataRoot: string; home: string; workspace: string; launched: LaunchResult<BootedRuntimeProfile>; edits: PluginEdits };

async function boot(dataRoot: string, workspace: string, attempt: LaunchAttempt): Promise<BootedRuntimeProfile> {
  const capabilitySet = { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T };
  const approvalBroker = { requestApproval: async (request: { requestId: string }) => ({ requestId: request.requestId, kind: "once" as const, decidedAt: new Date().toISOString() }) };
  const env = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, approvalBroker, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  return bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: createProfileComposition(RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      "host.approval": approvalBroker,
      ...createNodeToolHostServices({ workspaceRoot: workspace, tmpRoot: join(dataRoot, "runtime/tmp"), model: "test", readArtifact }),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: scriptedAdapter() }] },
    } }),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
    // Entries that are off by default (the external-CLI subagents) are switched on: a copy of an entry that is off never loads.
    disabledPlugins: [],
  });
}

async function launch(t: Pick<Fixture, "dataRoot" | "home" | "workspace">): Promise<Fixture> {
  resetRuntimeProcessGuardForTest();
  const launched = await launchWithFallback({ dataRoot: t.dataRoot, harnessHome: t.home, customDisabled: false, boot: attempt => boot(t.dataRoot, t.workspace, attempt) });
  const edits = createPluginEdits(getService(launched.value.context, AGENT_RUNTIME_SERVICE)!, { home: t.home, approve: async () => ({ approved: true }) });
  await edits.open();
  return { ...t, launched, edits };
}

async function restart(t: Fixture): Promise<Fixture> {
  await t.edits.close();
  await t.launched.value.shutdown();
  return launch(t);
}

/** Drops what differs between two identical runs: ids, times, durations, sequence and Harness revision numbers, the Session id and per-Harness UUIDs in paths. */
function normalize(value: unknown, sessionId: string): unknown {
  if (typeof value === "string") return value.replaceAll(sessionId, "<session>").replace(/\b\d+ms\b/g, "<n>ms").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
  if (Array.isArray(value)) return value.map(item => normalize(item, sessionId));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/(^id$|Id$|At$|^at$|^timestamp$|^time$|Ms$|^seq$|Seq$|^digest$|Digest$|^revision$)/.test(key)).map(([key, item]) => [key, normalize(item, sessionId)]));
}

let turns = 0;
/** What the running `main` Harness offers, and what one scripted turn records. */
async function observe(t: Fixture) {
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
  const sessionId = `turn-${++turns}`;
  await sessions.create(sessionId, t.workspace, "agent");
  const outcome = await runtime.runs.run(sessionId, { content: "读 note.txt，跑一条命令，记一条待办。", model: "test" });
  const events = (await sessions.inspectEvents(sessionId)).map(event => normalize({ type: event.type, data: event.data }, sessionId));
  return { outcome: outcome.outcome, tools, services, events };
}

describe("Harness plugin roundtrip (plan T3.12)", () => {
  let t: Fixture;
  let baseline: Awaited<ReturnType<typeof observe>>;
  beforeAll(async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "actspace-roundtrip-data-"));
    const home = await mkdtemp(join(tmpdir(), "actspace-roundtrip-home-"));
    const workspace = join(dataRoot, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "note.txt"), "往返测试的文件\n");
    t = await launch({ dataRoot, home, workspace });
    await getService(t.launched.value.context, SESSION_RUNTIME_SERVICE)!.create("roundtrip", workspace, "agent");
    baseline = await observe(t);
  }, 120_000);
  afterAll(async () => {
    await t?.edits.close();
    await t?.launched.value.shutdown();
    resetRuntimeProcessGuardForTest();
    if (t) await Promise.all([rm(t.dataRoot, { recursive: true, force: true }), rm(t.home, { recursive: true, force: true })]);
  });

  it("the catalog lists every Harness entry, and the scripted turn is repeatable", async () => {
    expect(HARNESS_ENTRIES).toHaveLength(36);
    const builtin = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!.harnesses.inspect("main").current!.description.composition;
    expect(builtin.entries.filter(entry => HARNESS_ENTRIES.includes(entry.entryId) && !(entry.enabled && entry.state !== "skipped")).map(entry => entry.entryId)).toEqual([]);
    expect(baseline.outcome).toBe("completed");
    expect(baseline.events.filter(event => (event as { type: string }).type === "tool/result")).toHaveLength(3);
    expect(await observe(t)).toEqual(baseline);
  }, 60_000);

  it.each(HARNESS_ENTRIES)("%s: copied unchanged, it checks, builds, applies and behaves like the built-in one", async id => {
    const bundle = `rt-${id}`;
    await t.edits.start({ name: bundle, purpose: `原样复制 ${id}`, sessionId: "roundtrip", copy: [id], bundle });
    const submitted = await t.edits.submit(bundle, `原样复制 ${id}`, {});
    if (submitted.application === "restart-required") {
      t = await restart(t);
      expect(t.launched).toMatchObject({ level: "pending", pending: { status: "applied", edit: bundle } });
    } else expect(submitted, JSON.stringify(submitted, null, 2)).toMatchObject({ application: "applied" });
    const running = getService(t.launched.value.context, AGENT_RUNTIME_SERVICE)!.harnesses.inspect("main").current!.description.composition;
    const entry = running.entries.find(item => item.entryId === id);
    expect(entry?.pluginId).toBe(`custom.${bundle}`);
    // Loaded, not only listed: an entry that is off keeps its slot off when replaced.
    expect(entry && entry.enabled && entry.state !== "skipped", JSON.stringify(entry)).toBe(true);

    expect(await observe(t)).toEqual(baseline);

    const restored = await t.edits.setBundleEnabled(bundle, false);
    if (restored.application === "restart-required") t = await restart(t);
    else expect(restored, JSON.stringify(restored, null, 2)).toMatchObject({ application: "applied" });
  }, 120_000);
});
