import { ServiceSettings } from "@actspace/settings";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectCordisAdmission } from "@actspace/cordis-adapter";
import { createNodeToolHostServices } from "@actspace/agent-host/node-ports";
import type { HandService } from "@actspace/hand-service";
import type { HandCallParams } from "@actspace/shared/host-protocol";
import { createProfileComposition, RUNTIME_PROFILE_IDS } from "../profiles/composition.js";
import { SEED_DISABLED_HOST_ENTRIES, seedDisabledPlugins } from "../plugin-catalog.js";
import { runtimeCordisConfigPath } from "../config-path.js";
import { bootProfileRuntime } from "../startup/boot.js";
import { createRuntimeHostServices } from "../startup/host-services.js";

/**
 * A server started from the seed with no model: Host rows and Harness entries the seed leaves out are off, the LLM
 * service has no route, and the hand serves the real tools of the main Harness.
 */
const KEYS = ["ZHIPU_API_KEY", "TAVILY_API_KEY", "TINYFISH_API_KEY", "EXA_API_KEY"] as const;
const localCommand = process.platform === "win32"
  ? { toolName: "pwsh", command: "Start-Sleep -Seconds 30" }
  : { toolName: "bash", command: "sleep 30" };
const HAND_TOOLS = [localCommand.toolName, "delete_file", "edit_file", "glob", "grep", "list_directory", "read_file", "task_list", "task_output", "task_stop", "web", "web_fetch", "web_search", "write_file"].sort();

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step().catch(() => undefined);
  cleanup = [];
  for (const key of KEYS) delete process.env[key];
});

async function bootSeed(options: { searchKey?: boolean; graceMs?: number; hostEntries?: readonly string[] } = {}) {
  for (const key of KEYS) delete process.env[key];
  const root = await mkdtemp(join(tmpdir(), "hand-seed-"));
  // Registered first, so it runs last, and also when the boot below fails.
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const settings = await ServiceSettings.open(root, async () => {});
  cleanup.push(() => settings.dispose());
  if (options.searchKey) await settings.port("search").set("tavily", "test-key");
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const host = { hostKind: "host" as const, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: "test", workspaceRef: workspace };
  const capabilitySet = { ids: host.capabilityCeiling, has: (id: string) => (host.capabilityCeiling as readonly string[]).includes(id), get: <T>(id: string): T => { throw new Error(`Unavailable capability ${id}`); } };
  const readArtifact = async () => { throw new Error("No artifacts in this test."); };
  const toolEnvironment = { workspaceRoot: workspace, permissionMode: "default" as const, hostCapabilities: new Set<string>(host.capabilityCeiling), capabilitySet, createArtifact: async () => { throw new Error("No artifacts in this test."); } };
  const hostServices = createRuntimeHostServices({ descriptor: host, dataRoot: root, workspaceRoot: workspace, toolEnvironment, services: {
    // No model: the LLM service mounts with no route.
    "actspace.host.llm": { credentials: { resolve: async () => ({}) }, routes: [] },
    ...createNodeToolHostServices({ settings, workspaceRoot: workspace, tmpRoot: join(root, "tmp"), dataRoot: root, readArtifact }),
  } });
  const profile = await bootProfileRuntime({ host, dataRoot: root, hostServices, toolEnvironment, composition: createProfileComposition(RUNTIME_PROFILE_IDS.host, host),
    cordis: { configPath: runtimeCordisConfigPath(), admission: await inspectCordisAdmission() },
    disabledPlugins: seedDisabledPlugins(), disabledHostEntries: options.hostEntries ?? SEED_DISABLED_HOST_ENTRIES,
    hand: { permissionCeiling: "default", disconnectGraceMs: options.graceMs ?? 30_000 },
    gracefulShutdownMs: 10_000, finalShutdownMs: 4_000,
  });
  cleanup.push(() => profile.shutdown());
  const service = profile.context.get!("hand.service") as HandService | undefined;
  if (service === undefined) throw new Error("hand.service was not published");
  return { profile, service, workspace, root };
}

async function call(service: HandService, overrides: Partial<HandCallParams>): Promise<HandCallParams> {
  const params = { sessionId: "desk-1", callId: "c1", turnId: "t1", stepId: "s1", toolName: "write_file",
    arguments: {}, permissionMode: "default" as const, ...overrides };
  const result = await service.evaluate("device-a", params);
  if (result.decision === "deny") throw new Error(result.message);
  const { evaluationId, digest } = result;
  const now = Date.now();
  return { ...params, evaluationId, decision: result.decision === "allow" ? { kind: "unneeded", digest }
    : { kind: "manual", digest, askedAt: now, decidedAt: now } };
}

describe("seed server without a model", () => {
  it("hands out 14 tools including web_search without a search key, none of them subagent, plugin-manager or present", async () => {
    const { service, workspace } = await bootSeed();
    const list = await service.tools();
    expect(list.tools.map(tool => tool.name).sort()).toEqual(HAND_TOOLS);
    expect(list.workspaceRoot).toBe(workspace);
    for (const hidden of ["remote_hand", "present", "agent", "agent_fork", "send_message", "list_subagent_models", "harness_inspect", "plugin_edit_start", "plugin_edit_copy", "plugin_edit_submit", "plugin_edit_discard"]) {
      expect(list.tools.map(tool => tool.name)).not.toContain(hidden);
    }
    expect(list.digest).toMatch(/^[0-9a-f]{64}$/);
  }, 30_000);

  it("hands out 14 tools with a search key", async () => {
    const { service } = await bootSeed({ searchKey: true });
    const names = (await service.tools()).tools.map(tool => tool.name).sort();
    expect(names).toEqual(HAND_TOOLS);
    expect(names).toHaveLength(14);
  }, 30_000);

  it("judges a desktop session in full access like default", async () => {
    const { service, workspace } = await bootSeed();
    const outside = join(tmpdir(), `hand-outside-${Date.now()}.txt`);
    const inside = join(workspace, "inside.txt");
    const asked = (mode: "default" | "full-access" | "auto-review", path: string) => service.evaluate("device-a", { callId: "test", sessionId: "desk-1", toolName: "write_file", arguments: { path, content: "x" }, permissionMode: mode });
    const byDefault = await asked("default", outside);
    expect(byDefault.decision).toBe("ask");
    if (byDefault.decision !== "ask") throw new Error("expected approval");
    for (const mode of ["full-access", "auto-review"] as const) {
      const other = await asked(mode, outside);
      expect(other).toMatchObject({ decision: "ask", reasons: byDefault.reasons, resources: byDefault.resources });
      if (other.decision === "ask") expect(other.digest).not.toBe(byDefault.digest);
    }
    expect(await asked("full-access", inside)).toMatchObject({ decision: "allow" });
    await expect(stat(outside)).rejects.toThrow();
  }, 30_000);

  it("executes one callId once", async () => {
    const { service, workspace } = await bootSeed();
    const path = join(workspace, "once.txt");
    const params = await call(service, { arguments: { path, content: "first" } });
    const first = await service.call("device-a", params);
    expect(first).toMatchObject({ callId: "c1", status: "completed" });
    expect(await readFile(path, "utf8")).toBe("first");
    await rm(path);
    const again = await service.call("device-a", { ...params, arguments: { path, content: "second" } });
    expect(again).toEqual(first);
    await expect(stat(path)).rejects.toThrow();
    expect(await service.result("device-a", { sessionId: "desk-1", callId: "c1" })).toEqual({ found: true, result: first });
  }, 30_000);

  it("ends a cancelled command as aborted", async () => {
    const { service } = await bootSeed();
    const running = service.call("device-a", await call(service, { callId: "sleep", toolName: localCommand.toolName, arguments: { command: localCommand.command, intent: "wait" } }));
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(await service.cancel("device-a", { sessionId: "desk-1", callId: "sleep" })).toEqual({ cancelled: true });
    expect(await running).toMatchObject({ callId: "sleep", status: "aborted" });
  }, 30_000);

  it("voids a running command as outcome-unknown when the device stays away past the grace time", async () => {
    const { service } = await bootSeed({ graceMs: 300 });
    const running = service.call("device-a", await call(service, { callId: "away", toolName: localCommand.toolName, arguments: { command: localCommand.command, intent: "wait" } }));
    await new Promise(resolve => setTimeout(resolve, 1500));
    service.deviceDisconnected("device-a");
    expect(await running).toMatchObject({ callId: "away", status: "outcome-unknown", failure: { code: "HAND_DISCONNECTED" } });
  }, 30_000);

  it("keeps every other seed entry out of the Host", async () => {
    const { profile } = await bootSeed();
    for (const service of ["english-learning", "desktop.app", "headless.runner"]) expect(profile.context.get!(service), service).toBeUndefined();
    expect(profile.context.get!("hand.service")).toBeDefined();
  }, 30_000);

  it("refuses a disabled Host entry id that is not a Host entry", async () => {
    await expect(bootSeed({ hostEntries: ["no-such-entry"] })).rejects.toThrow(/not a Host entry/);
  }, 30_000);
});
