import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { inspectCordisAdmission } from "@actspace/cordis-adapter";
import { EMPTY_LLM_USAGE } from "@actspace/llm-service";
import type { ContextEngineOptions, ContextEngineService } from "@actspace/context-engine";
import type { ContextTextsService } from "@actspace/shared";
import type { RuntimeSessionController } from "../session/session-controller.js";
import type { AgentRuntimeService } from "../harness/agent-runtime-plugin.js";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { PLUGIN_CATALOG } from "../plugin-catalog.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest } from "./boot.js";
import { createRuntimeHostServices } from "./host-services.js";

afterEach(() => { resetRuntimeProcessGuardForTest(); vi.restoreAllMocks(); });

it("loads the global texts before runtime and Host and passes that same service into a Session engine", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-texts-boot-"));
  const host = { hostKind: "host" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
  const composition = createProfileComposition(RUNTIME_PROFILE_IDS.host, host);
  const env = { workspaceRoot: root, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const ports = Object.fromEntries(["web-tools", "image-generation", "image-inspection", "deep-search", "document"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}), available: () => true }]));
  let profile: Awaited<ReturnType<typeof bootProfileRuntime>> | undefined;
  try {
    profile = await bootProfileRuntime({ host, dataRoot: root, toolEnvironment: env, composition, harnessStats: false, disabledPlugins: [],
      hostServices: createRuntimeHostServices({ descriptor: host, dataRoot: root, workspaceRoot: root, toolEnvironment: env, services: {
        ...ports, "actspace.host.remote": {},
        "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async () => (async function* () { yield { type: "done", stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text", text: "done" }] }; })() } }] },
      } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    });
    const texts = profile.context.get!("context.texts") as ContextTextsService;
    expect(texts).toBeDefined();
    expect(profile.context.get!("host.application")).toBeDefined();
    for (const id of ["agent-runtime", "english-learning"]) expect(PLUGIN_CATALOG.find(row => row.id === id)!.manifest.behaviors[0]!.injects).toContain("context.texts");
    const runtime = profile.context.get!("agent.runtime") as AgentRuntimeService;
    const lease = await runtime.harnesses.acquire("main");
    try {
      const tools = lease.getService<import("@actspace/tool-runtime").ToolRuntime>("tools.runtime")!;
      // Each Harness owns its table over the Host hub (V1-02 §5): the Harness's tools and engines read its own copy,
      // and the Host's `context.texts` sees what `main` registered.
      const harnessTexts = lease.getService<ContextTextsService>("context.texts")!;
      expect(harnessTexts).toBeDefined();
      expect(harnessTexts).not.toBe(texts);
      expect(tools.registry.texts).toBe(harnessTexts);
      const listed = new Set(texts.list().map(entry => entry.id));
      expect(C_TEXT_IDS).toHaveLength(77);
      for (const id of C_TEXT_IDS) expect(texts.list(), id).toContainEqual(expect.objectContaining({ id, owner: expect.objectContaining({ kind: "builtin" }) }));
      for (const id of CORE_TEXT_IDS) expect(listed.has(id), id).toBe(true);
      const definitions = tools.registry.listDefinitions();
      expect(definitions.map(tool => tool.name)).toEqual(expect.arrayContaining(["deep_search", "read_document"]));
      for (const tool of definitions) {
        expect(listed.has(`tool/${tool.name}/description`), tool.name).toBe(true);
        for (const id of parameterTextIds(tool.inputSchema, `tool/${tool.name}/params`)) expect(listed.has(id), id).toBe(true);
      }
      const engines = lease.getService<ContextEngineService>("context.engine")!;
      const probe = engines.create({ resolve: async () => { throw new Error("unused"); } });
      const prototype = Object.getPrototypeOf(probe);
      const original = prototype.toLlmInput;
      const observed: ContextTextsService[] = [];
      vi.spyOn(prototype, "toLlmInput").mockImplementation(function (this: { options: ContextEngineOptions }, ...args: unknown[]) {
        if (this.options.texts) observed.push(this.options.texts);
        return original.apply(this, args);
      });
      const sessions = profile.context.get!("session.runtime") as RuntimeSessionController;
      await sessions.create("texts-session", root, "chat");
      expect(await runtime.runs.run("texts-session", { content: "Hello", model: "test" })).toMatchObject({ outcome: "completed" });
      expect(observed.length).toBeGreaterThan(0);
      expect(observed.every(value => value === harnessTexts)).toBe(true);
      expect(texts.list()).toContainEqual(expect.objectContaining({
        id: "message/background-task/lost-agent",
        owner: { kind: "builtin", pluginId: "actspace.agent-runtime" },
        resident: false,
      }));
    } finally { await lease.release(); }
  } finally { await profile?.shutdown(); await rm(root, { recursive: true, force: true }); }
}, 20_000);

// Independent inventory: a missing production registration must fail this boot test.
const C_TEXT_IDS = [
  "prompt/auto-review/policy",
  "prompt/compaction/system",
  "prompt/compaction/template",
  "prompt/compaction/prior-summary-rules",
  "prompt/session-title",
  "prompt/deep-search/system",
  "prompt/image-inspection/system",
  "message/supplement/runtime-state",
  "message/supplement/background-tasks",
  "message/supplement/background-tasks-empty",
  "message/conversion/artifact-file-path",
  "message/conversion/artifact-file-unavailable",
  "message/conversion/tool-result-missing",
  "message/conversion/artifact-reference",
  "message/conversion/artifact-reference-unavailable",
  "message/conversion/file-reference-note",
  "message/tool-batch/not-visible",
  "message/tool-batch/unloaded",
  "message/supplement/execution-budget",
  "message/tool-output/truncation-note",
  "message/tool-output/truncated-by-window",
  "message/tool-output/truncated-by-bytes",
  "message/tool-output/saved",
  "message/tool-output/not-saved",
  "message/tool-output/references-omitted",
  "message/tool-output/detail-omitted",
  // Bash supplies this background hint. Windows registers PowerShell instead.
  process.platform === "win32" ? "tool/pwsh/description" : "message/tool-result/shell-background-started",
  "message/tool-result/list-directory-truncated",
  "message/tool-result/document-unsupported",
  "message/harness-engineer/first-task",
  "message/background-task/no-closing-message",
  "message/background-task/lost-agent",
  "message/background-task/lost-command",
  "message/background-task/user-stopped-agent",
  "message/background-task/user-stopped-command",
  "message/supplement/navigation",
  "message/supplement/navigation-sleeping",
  "message/supplement/sleeping-index-file",
  "message/supplement/reference-description",
  "message/supplement/reference-history",
  "message/subagent/subagent-approval-unavailable",
  "message/subagent/subagent-limit-reached",
  "message/subagent/unknown-model",
  "message/subagent/unknown-effort",
  "message/subagent/blocked-tool",
  "message/subagent/external-cannot-receive",
  "message/subagent/unknown-agent",
  "message/subagent/agent-finished",
  "message/subagent/cannot-message-self",
  "message/subagent/sibling-message-blocked",
  "message/subagent/background-started",
  "message/subagent/background-started-2",
  "message/subagent/background-started-3",
  "message/subagent/moved-to-background",
  "message/subagent/log-file-missing",
  "message/subagent/transcript-line",
  "message/subagent/while-running",
  "message/subagent/while-running-2",
  "message/subagent/result-truncated-suffix",
  "message/subagent/status-phrase",
  "message/subagent/status-phrase-2",
  "message/subagent/status-phrase-3",
  "message/subagent/status-phrase-4",
  "message/subagent/sync-result",
  "message/subagent/sync-result-2",
  "message/subagent/settle-summary",
  "message/subagent/settle-summary-2",
  "message/subagent/settle-summary-3",
  "message/subagent/settle-summary-4",
  "message/subagent/settle-summary-5",
  "message/subagent/closing-omitted-note",
  "message/subagent/message-delivered",
  "message/subagent/message-delivered-2",
  "message/subagent/task-guidance",
  "message/subagent/task-guidance-2",
  "message/subagent/task-guidance-3",
  "message/subagent/result-body",
] as const;

const CORE_TEXT_IDS = [
  "system/core/identity", "system/core/safety", "system/core/output-choice",
  "system/chat/identity", "system/chat/safety", "system/core/scripting", "system/core/scripting-bundled",
] as const;

function parameterTextIds(value: unknown, prefix: string, path = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const schema = value as Record<string, unknown>;
  const ids = path && typeof schema.description === "string" ? [`${prefix}/${path}`] : [];
  if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
    for (const [name, child] of Object.entries(schema.properties)) ids.push(...parameterTextIds(child, prefix, path ? `${path}.${name}` : name));
  }
  ids.push(...parameterTextIds(schema.items, prefix, path));
  return ids;
}
