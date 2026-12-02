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

it("loads the global texts before runtime and desktop and passes that same service into a Session engine", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-texts-boot-"));
  const host = { hostKind: "desktop" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
  const composition = createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host);
  const env = { workspaceRoot: root, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const ports = Object.fromEntries(["web-tools", "image-generation", "image-inspection"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}) }]));
  let profile: Awaited<ReturnType<typeof bootProfileRuntime>> | undefined;
  try {
    profile = await bootProfileRuntime({ host, dataRoot: root, toolEnvironment: env, composition, harnessStats: false,
      hostServices: createRuntimeHostServices({ descriptor: host, dataRoot: root, workspaceRoot: root, toolEnvironment: env, services: {
        ...ports, "actspace.host.desktop": {},
        "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async () => (async function* () { yield { type: "done", stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text", text: "done" }] }; })() } }] },
      } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    });
    const texts = profile.context.get!("context.texts") as ContextTextsService;
    expect(texts).toBeDefined();
    expect(profile.context.get!("desktop.app")).toBeDefined();
    for (const id of ["agent-runtime", "desktop-app"]) expect(PLUGIN_CATALOG.find(row => row.id === id)!.manifest.behaviors[0]!.injects).toContain("context.texts");
    const runtime = profile.context.get!("agent.runtime") as AgentRuntimeService;
    const lease = await runtime.harnesses.acquire("main");
    try {
      const tools = lease.getService<import("@actspace/tool-runtime").ToolRuntime>("tools.runtime")!;
      expect(tools.registry.texts).toBe(texts);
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
      expect(observed.every(value => value === texts)).toBe(true);
      expect(texts.list()).toEqual([]);
    } finally { await lease.release(); }
  } finally { await profile?.shutdown(); await rm(root, { recursive: true, force: true }); }
}, 20_000);
