import { ContextTextHub, CONTEXT_TEXTS_HOST_PORT_ID, createContextTextsHostPort } from "@actspace/context-texts";
import { apply as applyStatsReadModel, inject as statsReadModelInject } from "@actspace/stats-read-model/plugin";
import { createContextHost } from "./context-host.js";
import { codecs as contextCodecs } from "@actspace/context-engine/codec";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { mkdtemp, rm, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runtimeInstallation } from "./plugin-paths.js";
import { fileURLToPath } from "node:url";
import { defaultHarnessSharedModules, hostSharedModules, DEFAULT_HARNESS_HOST_MODULES } from "./default-harness.js";
import { SHARED_MODULE_SPECIFIERS } from "./shared-modules.generated.js";
import { createCordisRoot, publishPluginArtifact, pluginId } from "@actspace/cordis-adapter";
import { AgentRuntimeService } from "./agent-runtime-plugin.js";
import { AgentRegistry, allowedAgentModeTools } from "@actspace/agent";
import { AgentService, TaskLedger, taskCodecs } from "@actspace/agent-service";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { EMPTY_LLM_USAGE } from "@actspace/llm-service";
import { emptyRuntimePromptSource } from "@actspace/prompt";
import { ManagedRuns } from "./managed-runs.js";
import { RuntimeSessionController } from "../session/session-controller.js";
import { createAuxiliaryRequestRecorder } from "../session/auxiliary-request-recorder.js";
import { createNodeSandboxHostPort, type SandboxStatus } from "@actspace/sandbox";
import { createNodeDeepSearchPorts } from "@actspace/tool-deep-search";
import { createNodeDocumentPorts } from "@actspace/tool-document";
import { DEFAULT_HARNESS_ENTRIES, DEFAULT_HARNESS_KERNEL_ID } from "./default-harness-definition.js";
import { MAIN_AGENT_FORM } from "../main-agent-form.js";
import { harnessToolPluginEntries } from "../plugin-catalog.js";
import { ACTSPACE_SERVICE_DEFINITIONS, ACTSPACE_SERVICE_ROLE_METADATA } from "@actspace/cordis-adapter";
import { checkHarnessCompatibility, resolveHarnessPatch } from "@actspace/composition";

async function startDefaultLoop() {
  const directory = await mkdtemp(join(tmpdir(), "actspace-default-harness-"));
  const root = await createCordisRoot();
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); }); contextCodecs.forEach(codec => { registry.register(codec); });
  const sessions = new RuntimeSessionController({ dataRoot: directory, runtimeId: "fixed-default", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot: directory, runtimeId: "fixed-default", registry })));
  const host = { hostKind: "cli-run" as const, capabilityCeiling: [], runtimeContract: "actspace.runtime.v2" as const, invocationId: "fixed-default" };
  const toolEnvironment = { workspaceRoot: directory, hostCapabilities: new Set<string>(), capabilitySet: { ids: [], has: () => false, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const agentRegistry = new AgentRegistry();
  const controls = {
    observeChild: undefined as (() => Promise<void>) | undefined,
    holdRequest: false,
    // The first Run must activate even when these optional tools are hidden.
    deepSearchEnabled: false,
    documentEnabled: false,
    deepSeekConnected: false,
  };
  let requestEntered!: () => void;
  const entered = new Promise<void>(resolve => { requestEntered = resolve; });
  let reportSandbox!: (status: SandboxStatus | undefined) => void;
  const sandboxStatus = new Promise<SandboxStatus | undefined>(resolve => { reportSandbox = resolve; });
  const deepSearchFetch = vi.fn<typeof fetch>(async () => new Response('data: {"choices":[{"index":0,"delta":{"content":"- fact"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }));
  const documentFetch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ pages: [{ index: 0, text: "fixture page", finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } }));
  const contextHub = new ContextTextHub();
  const ports = {
    // One hub: the Host row reads the same table the Host texts land in, and each Harness copy sees them.
    "context.texts": contextHub.host(),
    [CONTEXT_TEXTS_HOST_PORT_ID]: createContextTextsHostPort(contextHub),
    "actspace.host.sandbox": createNodeSandboxHostPort(),
    "agent.registry": agentRegistry,
    // The Space services live on the Host and are handed into the Harness; the space tools only need them to exist.
    "space.roster": { get: async () => null, ownerOf: () => undefined, list: async () => [], observe: () => () => {} }, "space.service": { sessionContext: () => undefined }, "space.board": {},
    ...Object.fromEntries(["web-tools", "image-generation", "image-inspection"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}) }])),
    "actspace.host.tools.deep-search": {
      available: () => controls.deepSearchEnabled,
      createPorts: () => createNodeDeepSearchPorts({ available: () => controls.deepSearchEnabled, apiKey: () => controls.deepSeekConnected ? "fixture-ds" : undefined, fetchImpl: deepSearchFetch }),
    },
    "actspace.host.tools.document": {
      available: () => controls.documentEnabled,
      createPorts: () => createNodeDocumentPorts({ available: () => controls.documentEnabled, apiKey: () => controls.deepSeekConnected ? "fixture-ds" : undefined, workspaceRoot: directory, fetchImpl: documentFetch }),
    },
    "session.runtime": sessions,
    "llm.auxiliary-requests": createAuxiliaryRequestRecorder(sessions),
    "session.journal": { registry },
    "session.projection": { registerContributor: () => () => {} },
    "actspace.host.session": { dataRoot: directory, runtimeId: "test" },
    "actspace.host.agent": { installation: runtimeInstallation(), disabledHarnessEntries: ["browser-tools"], onSandboxStatus: reportSandbox, contextDisclosure: createContextHost(() => sessions, toolEnvironment), host, agentForm: MAIN_AGENT_FORM, toolEnvironment, workspaceRoot: directory, compositionDigest: "test", hostCapabilityDigest: "test", plugins: [] },
    "actspace.host.prompt": { workspaceRoot: directory, resolveSource: async () => emptyRuntimePromptSource() },
    "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "default", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async (input: { signal?: AbortSignal }) => (async function* () {
      if (controls.holdRequest) {
        requestEntered();
        if (!input.signal?.aborted) await new Promise<void>(resolve => input.signal?.addEventListener("abort", () => resolve(), { once: true }));
        yield { type: "aborted", reason: "host-stop", usage: EMPTY_LLM_USAGE }; return;
      }
      await controls.observeChild?.();
      yield { type: "done", stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text", text: "fixed loop result" }] }; })() } }] },
  };
  await root.mount("host", ctx => { for (const [name, value] of Object.entries(ports)) ctx.provide(name, value); }, { provides: Object.keys(ports) });
  // 手工装配的 Host 也提供默认 Harness 依赖的真实统计服务。
  await root.mount("stats-read-model", ctx => applyStatsReadModel({ get: id => ctx.context.get?.(id), provide: ctx.provide, effect: (callback, key) => ctx.context.effect?.(callback, key) }), { provides: ["stats.read-model"], inject: statsReadModelInject });
  const runtime = new AgentRuntimeService(root.context);
  await root.mount("subagent-host", ctx => { ctx.provide("actspace.host.subagents", runtime.subagents); ctx.provide("actspace.host.background-tasks", runtime.backgroundTasks); }, { provides: ["actspace.host.subagents", "actspace.host.background-tasks"] });
  const dispose = async () => {
    await runtime.dispose(); await sessions.closeAll(); await root.dispose(); await rm(directory, { recursive: true, force: true });
  };
  try {
    await runtime.initialize(root.context);
  } catch (error) {
    await dispose();
    throw error;
  }
  return { directory, sessions, runtime, agentRegistry, controls, sandboxStatus, deepSearchFetch, documentFetch, entered, dispose };
}

// These cases publish the full set of artifacts on disk alongside other CI workers.
const artifactTimeout = 60_000;

describe("default Harness", () => {
  let loop: Awaited<ReturnType<typeof startDefaultLoop>>;
  // Vitest clears every mock's call records before each test, so the fetches made while the Harness starts are counted here.
  let fetchesWhileStarting: { deepSearch: number; document: number };
  // 首次发布并挂载内核和工具插件单独计时。用例内还会真正执行两次原地更新。
  beforeAll(async () => {
    loop = await startDefaultLoop();
    fetchesWhileStarting = { deepSearch: loop.deepSearchFetch.mock.calls.length, document: loop.documentFetch.mock.calls.length };
    return loop.dispose;
  }, artifactTimeout);

  it("executes the default Loop from its fixed closure with Harness-owned policies", async ({ onTestFinished }) => {
    const { directory, sessions, runtime, agentRegistry, controls, sandboxStatus, deepSearchFetch, documentFetch, entered } = loop;
    // The exact fetch counts below only mean what they say if starting the Harness fetched nothing.
    expect(fetchesWhileStarting).toEqual({ deepSearch: 0, document: 0 });
    const harnesses = runtime.harnesses;
    // Existing core checkpoint policy stays a Host durability service.
    const failures: unknown[] = [];
    const app = new AgentService({ onFailure: (_id, error) => failures.push(error), openSession: id => sessions.resume(id), harnessId: () => "main", acquire: id => harnesses.acquire(id), readConfiguration: () => ({ mode: "chat", model: "test" }) });
    onTestFinished(() => app.dispose());
    await sessions.create("conversation", undefined, "chat");
    expect(agentRegistry.list()).toHaveLength(0);
    // Without a bundled nono only Seatbelt can serve, so the status is platform-dependent but always reported.
    expect(await sandboxStatus).toMatchObject(process.platform === "darwin" ? { available: true, isolation: "sandboxed", backend: { id: "seatbelt" } } : { available: false, isolation: "sandboxed" });
    await app.submit("conversation", "one", "Hello"); await app.waitForIdle("conversation");
    const state = await app.snapshot("conversation");
    expect(failures).toEqual([]);
    expect((await sessions.inspectEvents("conversation")).some(event => event.type === "plugin/actspace.context/state")).toBe(true);
    expect(state.runs).toHaveLength(1);
    expect(state.runs[0].state).toBe("completed");
    expect((await sessions.inspectEvents("conversation")).some(event => event.type === "assistant/message" && JSON.stringify(event.data).includes("fixed loop result"))).toBe(true);
    expect(agentRegistry.list()).toHaveLength(0);
    expect(harnesses.inspect().instances[0].users).toBe(0);
    // Keep a parent generation pinned while its child inherits the same generation.
    const parentLease = await harnesses.acquire("main");
    // Mode policy is assembled from the tool definitions the Harness registered (agent-forms-and-modes.md §5).
    const registry = parentLease.getService<import("@actspace/tool-runtime").ToolRuntime>("tools.runtime")!.registry;
    const definitions = registry.listDefinitions();
    const visible = (mode: import("@actspace/shared/runtime-v2").RuntimeAgentMode) => [...allowedAgentModeTools(mode, definitions)].sort();
    expect(visible("chat")).toEqual(["generate_image", "web"]);
    // The Space tools are registered with the base Harness; each model request drops them for a Session that is not in a Space (tool-space lifecycle test).
    expect(visible("plan")).toEqual(["add_member", "agent", "agent_fork", "assign_task", "board_read", "board_update", "glob", "grep", "inspect_image", "list_directory", "list_subagent_models", "message_agents", "propose_subscription", "read_file", "reply_external", "report_to_user", "send_file", "send_message", "session_history", "suggest_keep", "task_list", "task_output", "task_stop", "todo_read", "todo_write", "web_fetch", "web_search"]);
    // This fixture has no process grant. Windows must expose neither a fallback Bash nor an unusable PowerShell.
    expect(visible("agent").filter(name => name === "pwsh" || name === "bash")).toEqual(process.platform === "win32" ? [] : ["bash"]);
    expect(visible("agent")).toEqual(expect.arrayContaining(["edit_file", "present", "generate_image", "harness_inspect", "plugin_edit_start", "plugin_edit_copy", "plugin_edit_submit", "plugin_edit_discard"]));
    expect(visible("agent")).not.toContain("web");
    expect(visible("chat")).not.toContain("deep_search");
    const toolsFor = (mode: import("@actspace/shared/runtime-v2").RuntimeAgentMode) => allowedAgentModeTools(mode, registry.listDefinitions());
    controls.deepSearchEnabled = true;
    expect([...toolsFor("chat")].sort()).toEqual(["deep_search", "generate_image", "web"]);
    for (const mode of ["chat", "plan", "agent"] as const) {
      expect(toolsFor(mode).has("deep_search")).toBe(true);
      expect(toolsFor(mode).has("read_document")).toBe(false);
    }
    controls.documentEnabled = true;
    for (const mode of ["chat", "plan", "agent"] as const) expect(toolsFor(mode).has("read_document")).toBe(mode !== "chat");
    const enabledDefinitions = registry.listDefinitions();
    await writeFile(join(directory, "fixture.pdf"), "%PDF-1.7\nplaceholder\n");
    const context = { sessionId: "conversation", workspaceRoot: directory, signal: new AbortController().signal, reportProgress: () => {} } as never;
    const search = () => registry.capture("deep_search").executor.execute({ question: "fixture" }, context);
    const document = () => registry.capture("read_document").executor.execute({ path: "fixture.pdf" }, context);
    for (const connected of [true, false, true]) {
      controls.deepSeekConnected = connected;
      expect(registry.listDefinitions()).toEqual(enabledDefinitions);
      if (connected) {
        expect(await search()).toMatchObject({ status: "completed", summary: "0 searches · 0 sources" });
        expect(await document()).toMatchObject({ status: "completed", summary: "fixture.pdf · 1 page" });
      } else {
        expect(await search()).toMatchObject({ failure: { code: "DEEP_SEARCH_UNAVAILABLE" } });
        expect(await document()).toMatchObject({ failure: { code: "DOCUMENT_UNAVAILABLE" } });
        expect(deepSearchFetch).toHaveBeenCalledTimes(1);
        expect(documentFetch).toHaveBeenCalledTimes(1);
      }
    }
    expect(deepSearchFetch).toHaveBeenCalledTimes(2);
    expect(documentFetch).toHaveBeenCalledTimes(1); // Reconnected and served from the document cache.
    controls.deepSearchEnabled = false;
    for (const mode of ["chat", "plan", "agent"] as const) {
      expect(toolsFor(mode).has("deep_search")).toBe(false);
      expect(toolsFor(mode).has("read_document")).toBe(mode !== "chat");
    }
    controls.documentEnabled = false;
    expect(registry.listDefinitions()).toEqual(definitions);
    const reviewer = parentLease.getService<import("@actspace/auto-review").AutoReviewer>("approval.auto-review");
    expect(reviewer).toBeDefined();
    const reviewRoute = parentLease.getService<import("@actspace/llm-service").LlmService>("llm.service")!.routes.register({ routeId: "auto-review", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async input => {
      expect(input.request.tools).toEqual([]);
      expect(input.request.model).toBe("test");
      return (async function* () { yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text: '{"approved":true,"reason":"User requested inspection"}' }] }; })();
    } } });
    try {
      const session = sessions.getOpen("conversation")!;
      const priorTurn = (await sessions.inspectEvents("conversation")).find(event => event.type === "turn/start")!;
      const reviewOwner = { agentRunId: (priorTurn.data as Record<string, unknown>).agentRunId as string, turnId: "review-turn", stepId: "review-step", callId: "review-fixture" };
      expect(reviewOwner.agentRunId).toBeTruthy();
      const appendReview = (type: string, data: import("@actspace/session-journal").SessionEventCandidateV1["data"]) => session.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null });
      await appendReview("turn/start", reviewOwner);
      await appendReview("step/start", reviewOwner);
      await appendReview("tool/call", { ...reviewOwner, name: "shell" });
      expect(await reviewer!.review({ ...reviewOwner, sessionId: "conversation", logicalRequestId: "review-logical", model: "test", snapshot: { user: "inspect", action: "ls" }, signal: new AbortController().signal })).toMatchObject({ approved: true });
      expect(session.journal.events.filter(event => event.type === "llm/auxiliary-end").map(event => event.data)).toContainEqual(expect.objectContaining({ ...reviewOwner, purpose: "auto-review", status: "completed" }));
      await appendReview("tool/result", { ...reviewOwner, name: "shell", status: "completed" });
      await appendReview("step/end", reviewOwner);
      await appendReview("turn/end", reviewOwner);
      await sessions.create("route-regression", undefined, "chat");
      await app.submit("route-regression", "chat-route", "Use the main model, not the reviewer");
      await app.waitForIdle("route-regression");
      expect(failures).toEqual([]);
      expect((await sessions.inspectEvents("route-regression")).find(event => event.type === "request/header")?.data).toMatchObject({ routeId: "default" });
    } finally { await reviewRoute.dispose(); }
    const parentScope = parentLease.scope.child("parent-generation-one");
    // A second candidate must not duplicate the Host's history projection.
    expect((await harnesses.applyInPlace({ commit: "test", hostDigest: "test", bundles: {}, hostEntries: [] }, { edit: "second-selection" })).ok).toBe(true);
    await app.submit("conversation", "two", "Again"); await app.waitForIdle("conversation");
    expect((await app.snapshot("conversation")).runs.map(run => ({ revision: run.harness.revision, commit: run.harness.commit }))).toEqual([{ revision: 1, commit: "builtin" }, { revision: 2, commit: "test" }]);
    expect(failures).toEqual([]);
    expect(agentRegistry.list()).toHaveLength(0);
    try {
      const parent = sessions.getOpen("conversation")!;
      controls.observeChild = async () => {
        const childId = (await sessions.store.listSessionIds()).find(id => id !== "conversation")!;
        const before = (await sessions.inspectEvents(childId)).length;
        expect((await runtime.runs.service.snapshot(childId)).runs[0]?.state).toBe("running");
        expect((await sessions.inspectEvents(childId)).length).toBe(before);
      };
      expect(parent.header.sessionId).toBe("conversation");
      const childResult = await runtime.subagents.spawn({ sessionId: "conversation", callId: "child-call", scope: parentScope, description: "short result", prompt: "Report a short result", preset: "explore", background: false, parentToolNames: [], registeredToolNames: [], signal: new AbortController().signal });
      controls.observeChild = undefined;
      expect(childResult).toMatchObject({ ok: true, text: expect.stringContaining("fixed loop result") });
      const childSessionId = /Subagent (\S+) \(short result\) finished\./.exec(childResult.text)![1];
      // A client reading the finished child's task queue gets it without taking the child over (acceptance BUG-02).
      expect((await runtime.runs.service.snapshot(childSessionId)).runs).toEqual([expect.objectContaining({ state: "completed" })]);
      expect(sessions.getOpen(childSessionId)).toBeUndefined();
      // A finished subagent is closed: a message is refused and starts nothing.
      expect(await runtime.subagents.sendMessage({ sessionId: "conversation", callId: "follow-up", scope: parentScope, agentId: childSessionId, message: "One more" })).toMatchObject({ ok: false, code: "SUBAGENT_CLOSED" });
      expect(runtime.subagents.activeCount).toBe(0);
      const child = await sessions.resume(childSessionId);
      const childLedger = await TaskLedger.open(child);
      expect(childLedger.snapshot().runs).toEqual([
        expect.objectContaining({ state: "completed", harness: expect.objectContaining({ revision: 2 }), result: { status: "completed", text: "fixed loop result" } }),
      ]);
      expect(childLedger.snapshot().tasks).toEqual([expect.objectContaining({ state: "completed" })]);
      expect(parentLease.revision).toBe(1);
      expect(harnesses.inspect().instances.find(item => item.generationId === parentLease.generationId)?.users).toBe(1);
      expect(harnesses.inspect().instances.find(item => item.state === "current")?.users).toBe(1);
      expect(runtime.subagents.activeCount).toBe(0);
    } finally { await parentScope.dispose(); await parentLease.release(); }
    // Exercise the production adapter too: a normal stop must not reject its IPC-facing promise.
    const runs = new ManagedRuns(sessions, harnesses);
    try {
      await sessions.create("cancelled-conversation", undefined, "chat");
      controls.holdRequest = true;
      const running = runs.run("cancelled-conversation", { agentRunId: "cancelled-run", content: "wait", model: "test" });
      await entered;
      await runs.service.stop("cancelled-conversation", "cancelled-run");
      expect(await running).toMatchObject({ outcome: "cancelled", agentRunId: "cancelled-run" });
      expect((await runs.service.snapshot("cancelled-conversation")).runs[0]).toMatchObject({ state: "cancelled", result: { reason: "aborted" } });
      expect(harnesses.inspect().instances.every(item => item.users === 0)).toBe(true);
    } finally { await runs.dispose(); }
    controls.holdRequest = false;
    // Replace the actual execution factory with an independently published Loop implementation.
    const current = harnesses.inspect().current!;
    const manifest = current.description.composition.manifests.find(m => m.behaviors.some(b => b.entryId === "agent-factory"))!;
    const behavior = manifest.behaviors.find(b => b.entryId === "agent-factory")!;
    const sourceRoot = join(directory, "alternative-loop"); await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, "loop.js"), `export function apply(ctx) {
      ctx.provide('agent.run-factory', { create: async input => ({
        execute: async () => ({ outcome: 'completed', value: { implementation: 'alternative', priorEvents: input.session.journal.events.length } }), dispose: async () => {}
      }) });
      ctx.provide('actspace.agent.factory', { createSubagentLoop: async () => ({
        runTurn: async () => ({ reason: 'completed', finalText: 'alternative child' }), abort() {}, quiesce() {}, waitForIdle: async () => {}
      }) });
      ctx.provide('actspace.host-readable-files', { add() {}, has: () => false, remove() {} });
      ctx.provide('external-engine.availability', { availability: async () => ({ available: false }) });
    }`);
    const alternative = await publishPluginArtifact({ sourceRoot, artifactRoot: join(directory, "harness", "artifacts"), files: ["loop.js"], plugin: { ...manifest, pluginId: pluginId("alternative-loop"), behaviors: [{ ...behavior, module: "./loop.js" }], contributions: { services: [...behavior.provides ?? []], events: [], contributions: [] }, codecs: [] } });
    const oldParent = await harnesses.acquire("main");
    try {
      const applied = await harnesses.applyInPlace({ commit: "test", hostDigest: "test", bundles: { alternative: alternative.artifactId }, hostEntries: [], harnessPatch: { id: "alternative", provenance: "test", operations: [{ id: "alternative#1", kind: "replace", target: "agent-factory", artifactId: alternative.artifactId, manifestEntryId: "agent-factory" }] } }, { edit: "alternative-loop" });
      expect(applied.ok).toBe(true);
      await app.submit("conversation", "alternative", "Continue existing history"); await app.waitForIdle("conversation");
      expect(failures).toEqual([]);
      expect((await app.snapshot("conversation")).runs.at(-1)).toMatchObject({ harness: { revision: 3 }, result: { implementation: "alternative", priorEvents: expect.any(Number) } });
      const child = await runtime.subagents.spawn({ sessionId: "conversation", callId: "alternative-child", scope: oldParent.scope, description: "parent loop", prompt: "Run parent Loop", preset: "explore", background: false, parentToolNames: [], registeredToolNames: [], signal: new AbortController().signal });
      expect(child).toMatchObject({ ok: true, text: expect.stringContaining("alternative child") });
      expect(oldParent.revision).toBe(2);
    } finally { await oldParent.release(); }
  }, artifactTimeout);
});

it("derives the main Agent form from the catalog entries that declare tools", () => {
  const members = new Map(MAIN_AGENT_FORM.members.map(member => [member.id, member]));
  expect([...members.keys()]).toEqual([
    "actspace.filesystem-read", "actspace.filesystem-search", "actspace.filesystem-write", "actspace.web-tools", "actspace.deep-search", "actspace.tool-remote-hand", "actspace.image-generation",
    "actspace.shell-tools", "actspace.pwsh-tools", "actspace.image-inspection", "actspace.document", "actspace.todo", "actspace.browser-tools", "actspace.computer-use", "actspace.background-tasks",
    "actspace.subagent-tools", "actspace.subagent-codex", "actspace.subagent-claude-code", "actspace.stats-query", "actspace.plugin-manager",
    // The Space tools are registered in the base Harness; each request filters them out for a Session that is not in a Space (tool-space test).
    "actspace.space-tools",
    // 服务器上的 Space 成员工具（只在服务器的 Host 给了端口时登记）。
    "actspace.tool-space-remote",
  ]);
  expect(members.get("actspace.filesystem-read")).toMatchObject({ version: 2, required: true, toolNames: ["read_file", "list_directory", "present"] });
  expect(members.get("actspace.browser-tools")?.required).toBe(false);
  expect(members.get("actspace.subagent-codex")).toMatchObject({ version: 1, required: false, toolNames: ["agent_codex"] });
  expect(members.get("actspace.stats-query")).toMatchObject({ version: 1, required: true, toolNames: ["harness_stats"] });
  expect(members.get("actspace.plugin-manager")).toMatchObject({ required: true, toolNames: ["harness_inspect", "plugin_edit_start", "plugin_edit_copy", "plugin_edit_submit", "plugin_edit_discard"] });
  expect(MAIN_AGENT_FORM.members.every(member => !member.id.startsWith("actspace.context"))).toBe(true);
});

it("keeps Host compatibility modules in the persisted artifact canonical order", async () => {
  const modules = await defaultHarnessSharedModules(runtimeInstallation().resolveModule);
  expect(modules.map(module => module.specifier)).toEqual(modules.map(module => module.specifier).sort((a, b) => a.localeCompare(b)));
});

it("shares every module the kernel artifact declares through the Host's generated list", () => {
  for (const specifier of DEFAULT_HARNESS_HOST_MODULES) expect(SHARED_MODULE_SPECIFIERS, specifier).toContain(specifier);
});

it("resolves every module in the Host's shared list to an existing file", async () => {
  // hostSharedModules reads and hashes each resolved file, so a missing one rejects here.
  const modules = await hostSharedModules(runtimeInstallation().resolveModule);
  expect(modules.map(module => module.specifier)).toEqual([...SHARED_MODULE_SPECIFIERS].sort((a, b) => a.localeCompare(b)));
  for (const module of modules) expect(module.url.startsWith("file:"), module.specifier).toBe(true);
});

it("registers the sandbox manager and all platform backends as replaceable Harness entries", () => {
  const rows = new Map(DEFAULT_HARNESS_ENTRIES.map(row => [row[0], row]));
  expect(rows.get("sandbox")).toEqual(["sandbox", ["sandbox"], ["actspace.host.sandbox"]]);
  expect(rows.get("sandbox-nono")).toEqual(["sandbox-nono", [], ["sandbox", "actspace.host.sandbox"]]);
  expect(rows.get("sandbox-seatbelt")).toEqual(["sandbox-seatbelt", [], ["sandbox", "actspace.host.sandbox"]]);
  expect(rows.get("sandbox-windows")).toEqual(["sandbox-windows", [], ["sandbox", "actspace.host.sandbox"]]);
  expect(rows.get("sandbox-appcontainer")).toEqual(["sandbox-appcontainer", [], ["sandbox", "actspace.host.sandbox"]]);
});

it("publishes every tool plugin as its own artifact so a patch replaces one plugin without touching the kernel", async () => {
  const { prepareDefaultHarnessArtifact, DEFAULT_HARNESS_SHARED_SERVICES } = await import("./default-harness.js");
  const artifactRoot = await mkdtemp(join(tmpdir(), "actspace-tool-artifacts-"));
  try {
    const request = await prepareDefaultHarnessArtifact({ artifactRoot, sourceRoot: runtimeInstallation().defaultHarnessRoot, resolveModule: runtimeInstallation().resolveModule, hostCapabilities: ["process"] });
    const toolPlugins = harnessToolPluginEntries();
    expect(toolPlugins.map(entry => entry.id)).toEqual(["filesystem-read", "filesystem-search", "filesystem-write", "web-tools", "deep-search", "remote-hand", "image-generation", "shell-tools", "pwsh-tools", "image-inspection", "document", "todo-tools", "browser-tools", "computer-use", "background-tasks", "subagent-tools", "subagent-codex", "subagent-claude-code", "stats-query", "plugin-manager", "space-tools", "space-remote"]);
    expect(request.artifacts.size).toBe(toolPlugins.length + 1);
    expect(request.composition.manifests.map(manifest => manifest.pluginId)).toEqual([DEFAULT_HARNESS_KERNEL_ID, ...toolPlugins.map(entry => entry.manifest.pluginId)]);
    // The kernel keeps the loop, context and tools runtime; it no longer carries any tool plugin.
    const kernel = request.composition.manifests.find(manifest => manifest.pluginId === DEFAULT_HARNESS_KERNEL_ID)!;
    expect(kernel.behaviors.map(behavior => behavior.entryId)).toEqual(expect.arrayContaining(["agent-factory", "tools-runtime", "context-engine", "llm-service"]));
    expect(kernel.behaviors.some(behavior => toolPlugins.some(entry => entry.id === behavior.entryId))).toBe(false);
    // A tool plugin keeps its catalog identity and its single behavior points at the bundled `plugin.js`.
    const fsRead = request.composition.manifests.find(manifest => manifest.pluginId === "actspace.filesystem-read")!;
    expect(fsRead).toMatchObject({ version: "2.0.0", source: { kind: "builtin", reference: "builtin:actspace.filesystem-read" }, contributions: { tools: ["read_file", "list_directory", "present"] } });
    expect(fsRead.behaviors).toHaveLength(1);
    expect(fsRead.behaviors[0]).toMatchObject({ entryId: "filesystem-read", module: "./plugin.js", provides: ["tools.filesystem-read"] });
    // Entries keep the catalog order and each one names the artifact it loads from.
    expect(request.composition.entries.map(entry => entry.entryId)).toEqual(DEFAULT_HARNESS_ENTRIES.map(([id]) => id));
    expect(request.composition.entries.every(entry => typeof entry.artifactId === "string" && entry.provenance.startsWith("builtin:"))).toBe(true);
    const entry = (id: string) => request.composition.entries.find(row => row.entryId === id)!;
    expect(entry("sandbox-appcontainer")).toMatchObject({ pluginId: DEFAULT_HARNESS_KERNEL_ID, artifactId: request.artifacts.get(pluginId(DEFAULT_HARNESS_KERNEL_ID))!.artifactId });
    expect(entry("agent-factory")).toMatchObject({ pluginId: DEFAULT_HARNESS_KERNEL_ID, artifactId: request.artifacts.get(pluginId(DEFAULT_HARNESS_KERNEL_ID))!.artifactId });
    expect(entry("filesystem-read")).toMatchObject({ pluginId: "actspace.filesystem-read", pluginVersion: "2.0.0", artifactId: request.artifacts.get(pluginId("actspace.filesystem-read"))!.artifactId });

    // Replace the file-reading plugin with an independently published build of the same plugin id.
    const sourceRoot = join(artifactRoot, "alternative-fs-read"); await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, "plugin.js"), "export function apply(ctx) { ctx.provide('tools.filesystem-read', Object.freeze({ definitions: [], registrations: [] })); }\n");
    const alternative = await publishPluginArtifact({ sourceRoot, artifactRoot, files: ["plugin.js"], plugin: { ...fsRead, version: "2.0.1", source: { kind: "builtin", reference: "builtin:actspace.filesystem-read" } } });
    const patch = { id: "alternative-fs-read", provenance: "test", operations: [{ id: "replace", kind: "replace" as const, target: "filesystem-read", artifactId: alternative.artifactId, manifestEntryId: "filesystem-read" }] };
    const patched = resolveHarnessPatch(request.composition, patch, [...request.artifacts.values(), alternative]);
    const replaced = patched.entries.find(row => row.entryId === "filesystem-read")!;
    expect(replaced).toMatchObject({ pluginId: "actspace.filesystem-read", pluginVersion: "2.0.1", artifactId: alternative.artifactId, module: "./plugin.js" });
    expect(patched.entries.filter(row => row.entryId !== "filesystem-read").map(row => row.artifactId)).toEqual(request.composition.entries.filter(row => row.entryId !== "filesystem-read").map(row => row.artifactId));
    expect(patched.entries.some(row => row.artifactId === request.artifacts.get(pluginId("actspace.filesystem-read"))!.artifactId)).toBe(false);
    const host = { capabilities: ["process"], services: DEFAULT_HARNESS_SHARED_SERVICES.map(id => ({ id, version: 1 })), events: [], sharedModules: await defaultHarnessSharedModules(runtimeInstallation().resolveModule), codecArtifacts: [] };
    expect(checkHarnessCompatibility(patched, [...request.artifacts.values(), alternative], host)).toEqual([]);
    expect(patched.digest).not.toBe(request.composition.digest);
  } finally { await rm(artifactRoot, { recursive: true, force: true }); }
}, artifactTimeout);

it("keeps kernel service implementations out of the tool plugin artifacts", async () => {
  // 每个工具插件单独打包。插件按服务定义取内核的服务，定义所在的包如果让打包器保留了整个模块，
  // 服务的实现类（`extends Service` 的那些）就会被复制进每一个插件的产物：产物变大，还多出一份不该存在的类。
  const pluginsRoot = fileURLToPath(new URL("../../dist/default-harness/plugins/", import.meta.url));
  const carried: string[] = [];
  for (const entry of harnessToolPluginEntries()) {
    const source = await readFile(join(pluginsRoot, entry.id, "plugin.js"), "utf8");
    // 打包器把类写成 `var X = class extends Service {`，重名时基类会带数字后缀。
    for (const match of source.matchAll(/(?:(\w+) = class|class (\w+)) extends Service\d*\b/g)) carried.push(`${entry.id}: ${match[1] ?? match[2]}`);
  }
  // 这里失败时：把服务定义放进只对实现做类型引用的模块（各包的 `service-keys.ts`），并在定义所属的包的 package.json 里写 `"sideEffects": false`。
  expect(carried).toEqual([]);
});

it("recognizes shared error types by shape in every built artifact, never by class identity", async () => {
  // 每份产物（内核、每个工具插件）都打包了一份自己的错误类。读文件工具里抛出的权限拒绝错误，
  // 在内核里用 instanceof 判断会失败，退化成通用的"执行失败"。所以产物里不能出现对这些类的 instanceof。
  const root = fileURLToPath(new URL("../../dist/default-harness/", import.meta.url));
  const files = [...(await readdir(root)).filter(name => name.endsWith(".js")), ...harnessToolPluginEntries().map(entry => join("plugins", entry.id, "plugin.js"))];
  expect(files.length).toBeGreaterThan(1);
  const found: string[] = [];
  for (const file of files) {
    const source = await readFile(join(root, file), "utf8");
    for (const match of source.matchAll(/instanceof (ToolRuntimeError|LlmRuntimeError|ProviderProxyError|SessionError|AgentRuntimeError)\d*\b/g)) found.push(`${file}: ${match[1]}`);
  }
  expect(found).toEqual([]);
});

it("keeps the service contract's owner table in step with the tool plugin manifests", () => {
  // `service-contract.ts` is audit metadata for the contract matrix; the catalog is the source of truth.
  const definitions = Object.values(ACTSPACE_SERVICE_DEFINITIONS);
  const roles = Object.values(ACTSPACE_SERVICE_ROLE_METADATA);
  for (const entry of harnessToolPluginEntries()) {
    const packageName = entry.module.split("/").slice(0, 2).join("/");
    for (const serviceId of entry.manifest.behaviors[0]!.provides ?? []) {
      const definition = definitions.find(item => item.id === serviceId);
      if (!definition) continue;
      expect(definition.owner, `${serviceId} owner`).toBe(packageName);
      expect(roles.find(role => role.definitionId === serviceId), `${serviceId} role`).toMatchObject({ providerOwner: packageName, providerId: `${entry.manifest.behaviors[0]!.entryId}:default` });
    }
  }
});

it("puts the Host's plugin settings over each manifest's config defaults", async () => {
  const { prepareDefaultHarnessArtifact } = await import("./default-harness.js");
  const artifactRoot = await mkdtemp(join(tmpdir(), "actspace-entry-config-"));
  try {
    const request = await prepareDefaultHarnessArtifact({ artifactRoot, sourceRoot: runtimeInstallation().defaultHarnessRoot, resolveModule: runtimeInstallation().resolveModule, hostCapabilities: ["process"], entryConfig: { "browser-tools": { disposeHost: true } } });
    const config = (id: string) => request.composition.entries.find(entry => entry.entryId === id)?.config;
    expect(config("browser-tools")).toEqual({ disposeHost: true });
    expect(config("subagent-codex")).toEqual({});
    expect(config("subagent-claude-code")).toEqual({});
    expect(config("shell-tools")).toEqual({});
  } finally { await rm(artifactRoot, { recursive: true, force: true }); }
}, artifactTimeout);
