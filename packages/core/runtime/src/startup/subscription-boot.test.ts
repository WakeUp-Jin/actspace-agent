import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { inspectCordisAdmission } from "@actspace/cordis-adapter";
import { EMPTY_LLM_USAGE } from "@actspace/llm-service";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { bootProfileRuntime, resetRuntimeProcessGuardForTest } from "./boot.js";
import { createRuntimeHostServices } from "./host-services.js";

afterEach(() => { resetRuntimeProcessGuardForTest(); vi.restoreAllMocks(); });

async function boot(extra: (root: string) => Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "subscription-boot-"));
  const host = { hostKind: "desktop" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
  const composition = createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host);
  const env = { workspaceRoot: root, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: <T>() => ({}) as T }, createArtifact: async () => { throw new Error("unused"); } };
  const ports = Object.fromEntries(["web-tools", "image-generation", "image-inspection", "deep-search", "document"].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}), available: () => true }]));
  const profile = await bootProfileRuntime({ host, dataRoot: root, toolEnvironment: env, composition, harnessStats: false, disabledPlugins: [],
    hostServices: createRuntimeHostServices({ descriptor: host, dataRoot: root, workspaceRoot: root, toolEnvironment: env, services: {
      ...ports, "actspace.host.desktop": {}, ...extra(root),
      "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [{ routeId: "test", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: { adapterVersion: "test", dispatch: async () => (async function* () { yield { type: "done", stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text", text: "done" }] }; })() } }] },
    } }), cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
  });
  return { profile, root };
}

it("starts without the subscription group and says why when the Host has no secrets store", async () => {
  const { profile, root } = await boot(() => ({}));
  try {
    expect(profile.context.get!("im.subscription")).toBeUndefined();
    const found = profile.getDiagnostics().diagnostics.filter(item => item.code === "SUBSCRIPTION_UNAVAILABLE");
    expect(found).toHaveLength(1);
    expect(JSON.stringify(found)).not.toMatch(/secret value/i);
  } finally { await profile.shutdown(); await rm(root, { recursive: true, force: true }); }
});

it("loads the subscription group when the Host provides the secrets port", async () => {
  const store = new Map<string, string>();
  const { profile, root } = await boot(dir => ({ "actspace.host.subscription": { dataRoot: dir, secrets: { get: async (id: string) => store.get(id), set: async (id: string, value: string) => { store.set(id, value); }, delete: async (id: string) => { store.delete(id); } } } }));
  try {
    expect(profile.context.get!("im.subscription")).toBeDefined();
    expect(profile.getDiagnostics().diagnostics.some(item => item.code === "SUBSCRIPTION_UNAVAILABLE")).toBe(false);
  } finally { await profile.shutdown(); await rm(root, { recursive: true, force: true }); }
});
