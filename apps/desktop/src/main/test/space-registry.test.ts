// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const { bootDesktopRuntime } = vi.hoisted(() => ({ bootDesktopRuntime: vi.fn() }));
vi.mock("../runtime-v2/desktop-host-adapter", () => ({ bootDesktopRuntime }));
import { DesktopRuntimeRegistry, type DesktopRuntimeRegistryOptions } from "../runtime-v2/runtime-registry";
import type { RuntimeModule } from "../runtime-v2/runtime-loader";

type FakeAgent = { id: string; scope: "global" | { space: string } };
const AGENTS: Record<string, FakeAgent> = { agt_global: { id: "agt_global", scope: "global" }, agt_local: { id: "agt_local", scope: { space: "spc_x" } } };

/** A booted Host with a roster; `createMainSession` records the ownership it was given. */
function booted() {
  const createMainSession = vi.fn(async (sessionId?: string) => ({ sessionId: sessionId ?? "ses_new", throughJournalSeq: 0 }));
  const app = { subscribeSessionProjection: vi.fn(() => vi.fn()), listSessions: vi.fn(async () => []), browserAvailable: () => false, isIdleForReconfigure: vi.fn(async () => true), createMainSession };
  const roster = { get: vi.fn(async (id: string) => AGENTS[id] ?? null) };
  const space = { list: vi.fn(async () => []) };
  const services: Record<string, unknown> = { "desktop.app": app, "space.roster": roster, "space.service": space };
  const profile = { context: { get: (name: string) => services[name] }, getState: () => ({ state: "ready", runtimeInstanceId: "test" }), shutdown: vi.fn(async () => {}) };
  return { browserReady: false, profile, createMainSession, roster, space };
}

describe("DesktopRuntimeRegistry Space support", () => {
  const roots: string[] = [];
  const registries: DesktopRuntimeRegistry[] = [];
  afterEach(async () => {
    await Promise.all(registries.splice(0).map((registry) => registry.dispose()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    vi.clearAllMocks();
  });

  async function setup() {
    const dataRoot = await mkdtemp("/tmp/actspace-space-registry-");
    roots.push(dataRoot);
    await mkdir(join(dataRoot, "w"), { recursive: true });
    await mkdir(join(dataRoot, "harness", "state"), { recursive: true });
    await writeFile(join(dataRoot, "harness", "state", "approved.json"), JSON.stringify({
      schemaVersion: 1, fallbacks: [],
      approved: { commit: "c-approved", hostDigest: "h", bundles: {}, hostEntries: [] },
      lastGood: { commit: "c-good", hostDigest: "h", bundles: {}, hostEntries: [] },
    }));
    const runtime = await import("@actspace/runtime");
    const module = { launchWithFallback: runtime.launchWithFallback, deliverRestartNotices: runtime.deliverRestartNotices } as unknown as RuntimeModule;
    const registry = new DesktopRuntimeRegistry({ roots: { dataRoot, workspaceRoot: join(dataRoot, "w"), defaultWorkspaceRoot: join(dataRoot, "w") }, loadModule: async () => module,
      browser: { getStatus: async () => ({ bridgeReady: true }), socketPath: "/tmp/actspace-space-registry.sock", setRuntimeReady: vi.fn(), setBootRecoveryMode: vi.fn() } } as unknown as DesktopRuntimeRegistryOptions);
    registries.push(registry);
    return registry;
  }

  it("exposes the Space services of the running Host, and none before it starts", async () => {
    const registry = await setup();
    expect(registry.spaceServices()).toEqual({});
    const host = booted();
    bootDesktopRuntime.mockResolvedValue(host);
    await registry.boot();
    expect(registry.spaceServices()).toMatchObject({ roster: host.roster, space: host.space });
  }, 60_000);

  it("creates a session owned by a global Agent and passes the ownership to the Host", async () => {
    const registry = await setup();
    const host = booted();
    bootDesktopRuntime.mockResolvedValue(host);
    await registry.boot();
    await registry.createSession("ses_owned", undefined, undefined, undefined, "agt_global");
    expect(host.createMainSession).toHaveBeenCalledWith("ses_owned", expect.any(String), undefined, undefined, undefined, { agentId: "agt_global" });
  }, 60_000);

  it("refuses a local Agent and an Agent that is not in the roster, and creates nothing", async () => {
    const registry = await setup();
    const host = booted();
    bootDesktopRuntime.mockResolvedValue(host);
    await registry.boot();
    await expect(registry.createSession("ses_a", undefined, undefined, undefined, "agt_local")).rejects.toThrow(/local Agent/);
    await expect(registry.createSession("ses_b", undefined, undefined, undefined, "agt_missing")).rejects.toThrow(/not in this Host's roster/);
    expect(host.createMainSession).not.toHaveBeenCalled();
  }, 60_000);

  it("reports closing before the Host shuts down and ready again after a restart, and stops after unsubscribing", async () => {
    const registry = await setup();
    const phases: string[] = [];
    const stop = registry.subscribeProfileLifecycle((phase) => phases.push(phase));
    bootDesktopRuntime.mockImplementation(async () => booted());
    await registry.boot();
    expect(phases).toEqual(["ready"]);
    // A browser bridge change restarts the Host in place: dispose(true) then boot again.
    await expect(registry.refreshBrowser()).resolves.toBe(true);
    expect(phases).toEqual(["ready", "closing", "ready"]);
    stop();
    await registry.dispose(true);
    expect(phases).toEqual(["ready", "closing", "ready"]);
  }, 60_000);
});
