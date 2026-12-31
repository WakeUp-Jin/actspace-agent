import { ContextTextHub, CONTEXT_TEXTS_HOST_PORT_ID, createContextTextsHostPort } from "@actspace/context-texts";
import { apply as applyStatsReadModel, inject as statsReadModelInject } from "@actspace/stats-read-model/plugin";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runtimeInstallation } from "./plugin-paths.js";
import type { StartupSelection } from "@actspace/boot";
import type { CompositionEntry } from "@actspace/bundle";
import { createCordisRoot, entryId, pluginId, publishPluginArtifact, serviceId } from "@actspace/cordis-adapter";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { taskCodecs } from "@actspace/agent-service";
import { codecs as contextCodecs } from "@actspace/context-engine/codec";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { AgentRegistry } from "@actspace/agent";
import { EMPTY_LLM_USAGE, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { emptyRuntimePromptSource } from "@actspace/prompt";
import { createNodeSandboxHostPort } from "@actspace/sandbox";
import { AgentRuntimeService } from "./agent-runtime-plugin.js";
import { RuntimeSessionController } from "../session/session-controller.js";
import { createAuxiliaryRequestRecorder } from "../session/auxiliary-request-recorder.js";
import { createContextHost } from "./context-host.js";
import { MAIN_AGENT_FORM } from "../main-agent-form.js";

const PROBE_PLUGIN = `
export const inject = ["tools.runtime"];
export function apply(ctx) {
  const handle = ctx.get("tools.runtime").register({
    definition: { abiVersion: 2, pluginId: "custom.probe", name: "probe_tool", definitionVersion: 1, description: "Probe tool", inputSchema: { type: "object", properties: {}, additionalProperties: false }, effects: [], modes: ["chat", "plan", "agent"], concurrency: "shared", sensitiveArgumentPaths: [], resultSchemaVersion: 1 },
    executor: { concurrencySafe: true, execute: async () => ({ status: "completed", summary: "probed", modelOutput: [{ type: "json", value: { probed: true } }] }) },
  });
  ctx.effect(() => () => handle.dispose());
}`;

/** Bundle `probe`: one plugin inserted as `probe-tools` that registers `probe_tool` (plugin id `custom.probe`). */
async function probeSelection(directory: string, artifactRoot: string): Promise<StartupSelection> {
  const sourceRoot = join(directory, "probe-source");
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, "plugin.js"), PROBE_PLUGIN);
  const artifact = await publishPluginArtifact({ sourceRoot, artifactRoot, files: ["plugin.js"], plugin: {
    schemaVersion: 1, pluginId: pluginId("custom.probe"), version: "1", name: "probe", runtimeContract: "actspace.runtime.v2", source: { kind: "evolved", reference: "custom:probe" }, codecs: [],
    behaviors: [{ entryId: entryId("custom.probe.tools"), module: "./plugin.js", required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null, provides: [], injects: [serviceId("tools.runtime")], contracts: { services: { provides: [], requires: [{ id: "tools.runtime", version: 1 }] }, events: { provides: [], requires: [] } } }],
    contributions: { services: [], events: [], contributions: [] },
  } });
  return { commit: "c1", hostDigest: "h", bundles: { probe: artifact.artifactId }, hostEntries: [],
    harnessPatch: { id: "custom-bundles", provenance: "harness-repo", operations: [{ id: "probe#1", kind: "insert", entry: { entryId: "probe-tools", artifactId: artifact.artifactId, manifestEntryId: "custom.probe.tools" } as CompositionEntry }] } };
}

it("a plugin changed in place mid-turn adds and removes its tool from the next step; Chat mode never sees it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-in-place-"));
  const root = await createCordisRoot();
  const registry = createCoreCodecRegistry(); [...taskCodecs, ...contextCodecs].forEach(c => { registry.register(c); });
  const sessions = new RuntimeSessionController({ dataRoot: directory, runtimeId: "in-place", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot: directory, runtimeId: "in-place", registry })));
  let runtime!: AgentRuntimeService;
  const toolEnvironment = { workspaceRoot: directory, hostCapabilities: new Set(["process"]), capabilitySet: { ids: ["process"], has: (id: string) => id === "process", get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); }, approvalBroker: { requestApproval: async (request: any) => ({ requestId: request.requestId, kind: "once" as const, decidedAt: new Date().toISOString() }) } };
  const host = { hostKind: "cli-run" as const, capabilityCeiling: ["process"], runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
  let phase = "agent"; let step = 0;
  let selection!: StartupSelection;
  const empty: StartupSelection = { commit: "c0", hostDigest: "h", bundles: {}, hostEntries: [] };
  const seen: Array<{ phase: string; step: number; tools: string[] }> = [];
  const applied: boolean[] = [];
  const contextHub = new ContextTextHub();
  const disabled = new Set(["read_file"]);
  let imageConfigured = false;
  const ports = {
    // One hub: the Host row reads the same table the Host texts land in, and each Harness copy sees them.
    "context.texts": contextHub.host(),
    [CONTEXT_TEXTS_HOST_PORT_ID]: createContextTextsHostPort(contextHub),
    "actspace.host.sandbox": createNodeSandboxHostPort(),
    "agent.registry": new AgentRegistry(),
    "space.roster": { get: async () => null, ownerOf: () => undefined, list: async () => [], observe: () => () => {} }, "space.service": { sessionContext: () => undefined }, "space.board": {},
    ...Object.fromEntries(["web-tools", "image-inspection"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}) }])),
    "actspace.host.tool-policy": { isDisabled: (name: string) => disabled.has(name) },
    "actspace.host.tools.image-generation": { createPorts: () => ({}), available: () => imageConfigured },
    "session.runtime": sessions,
    "llm.auxiliary-requests": createAuxiliaryRequestRecorder(sessions), "session.journal": { registry }, "session.projection": { registerContributor: () => () => {} },
    "actspace.host.session": { dataRoot: directory, runtimeId: "in-place" },
    "actspace.host.agent": { installation: runtimeInstallation(), disabledHarnessEntries: [], evolution: { inspect: (context: any) => runtime.evolution.inspect(context), execute: (args: any, context: any) => runtime.evolution.execute(args, context) }, contextDisclosure: createContextHost(() => sessions, toolEnvironment), host, agentForm: MAIN_AGENT_FORM, toolEnvironment, workspaceRoot: directory, compositionDigest: "test", hostCapabilityDigest: "test", plugins: [] },
    "actspace.host.prompt": { workspaceRoot: directory, resolveSource: async () => emptyRuntimePromptSource() },
    "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async (input: LlmAdapterDispatchInput) => (async function* () {
      seen.push({ phase, step, tools: input.request.tools.map(t => t.name) });
      let call: string | undefined;
      // Step 0 adds the plugin and calls before the tool is listed; step 1 calls it with it listed;
      // step 2 removes the plugin and then calls the tool it was just shown; step 3 stops.
      if (phase === "agent" && step === 0) {
        disabled.clear();
        imageConfigured = true;
        applied.push((await runtime.harnesses.applyInPlace(selection, { edit: "add-probe" })).ok);
        call = "probe_tool";
      } else if (phase === "agent" && step === 1) {
        disabled.add("read_file");
        imageConfigured = false;
        call = "probe_tool";
      } else if (phase === "agent" && step === 2) {
        applied.push((await runtime.harnesses.applyInPlace(empty, { edit: "remove-probe" })).ok);
        call = "probe_tool";
      }
      step++;
      yield call ? { type: "done" as const, stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call" as const, callId: `${phase}-${step}`, name: call, arguments: "{}" }] } : { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: "done" }] };
    })() } }] },
  };
  await root.mount("host", ctx => { for (const [name, value] of Object.entries(ports)) ctx.provide(name, value); }, { provides: Object.keys(ports) });
  // 手工装配的 Host 也提供默认 Harness 依赖的真实统计服务。
  await root.mount("stats-read-model", ctx => applyStatsReadModel({ get: id => ctx.context.get?.(id), provide: ctx.provide, effect: (callback, key) => ctx.context.effect?.(callback, key) }), { provides: ["stats.read-model"], inject: statsReadModelInject });
  runtime = new AgentRuntimeService(root.context);
  await root.mount("subagent-host", ctx => { ctx.provide("actspace.host.subagents", runtime.subagents); ctx.provide("actspace.host.background-tasks", runtime.backgroundTasks); }, { provides: ["actspace.host.subagents", "actspace.host.background-tasks"] });
  await runtime.initialize(root.context);
  try {
    selection = await probeSelection(directory, join(directory, "harness", "artifacts"));
    await sessions.create("agent", undefined, "agent");
    await sessions.create("chat", undefined, "chat");
    const outcome = await runtime.runs.run("agent", { content: "Probe", model: "test" });
    expect(outcome).toMatchObject({ outcome: "completed" });
    expect(applied).toEqual([true, true]);
    const tools = (at: number) => seen.find(item => item.phase === "agent" && item.step === at)?.tools ?? [];
    for (const name of ["read_file", "generate_image"]) {
      expect(tools(0)).not.toContain(name);
      expect(tools(1)).toContain(name);
      expect(tools(2)).not.toContain(name);
    }
    expect(tools(0)).toContain("list_directory");
    expect(tools(0)).not.toContain("probe_tool");
    expect(tools(1)).toContain("probe_tool");
    expect(tools(2)).toContain("probe_tool");
    expect(tools(3)).not.toContain("probe_tool");
    // The Space tools are registered with the base Harness, but a Session outside any Space never gets them in a model request.
    expect(seen.flatMap(item => item.tools).filter(name => ["message_agents", "add_member", "update_member", "report_to_user", "suggest_keep"].includes(name))).toEqual([]);
    const results = (await sessions.inspectEvents("agent")).filter(e => e.type === "tool/result").map(e => e.data as { status: string; summary: string });
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ status: "denied", summary: expect.stringContaining("not visible in this Agent scope") });
    expect(JSON.stringify(results[1])).toContain('"probed":true');
    expect(results[2]).toMatchObject({ status: "denied", summary: expect.stringContaining("probe_tool was unloaded after this step's tool list was sent") });

    expect((await runtime.harnesses.applyInPlace(selection, { edit: "add-probe-again" })).ok).toBe(true);
    phase = "chat"; step = 0;
    await runtime.runs.run("chat", { content: "Hello", model: "test" });
    expect(seen.filter(item => item.phase === "chat").every(item => !item.tools.includes("probe_tool"))).toBe(true);
  } finally { await runtime.dispose(); await sessions.closeAll(); await root.dispose(); await rm(directory, { recursive: true, force: true }); }
}, 30000);
