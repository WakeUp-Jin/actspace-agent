// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const { bootDesktopRuntime } = vi.hoisted(() => ({ bootDesktopRuntime: vi.fn() }));
vi.mock("../runtime-v2/desktop-host-adapter", () => ({ bootDesktopRuntime }));
import { DesktopRuntimeRegistry, type DesktopRuntimeRegistryOptions } from "../runtime-v2/runtime-registry";
import type { RuntimeModule } from "../runtime-v2/runtime-loader";
import type { ContextTextBundle } from "@actspace/shared";

/** A booted Host as far as the registry looks at it. */
function booted(bundles?: readonly ContextTextBundle[]) {
  const app = { subscribeSessionProjection: vi.fn(() => vi.fn()), listSessions: vi.fn(async () => []), browserAvailable: () => false, isIdleForReconfigure: vi.fn(async () => true) };
  return { browserReady: false, profile: { context: { get: (name: string) => name === "desktop.app" ? app : name === "context.texts" && bundles ? { snapshot: () => ({ bundles }) } : undefined }, getState: () => ({ state: "ready", runtimeInstanceId: "test" }), shutdown: vi.fn(async () => {}) } };
}

describe("DesktopRuntimeRegistry start with fallback", () => {
  const roots: string[] = [];
  const registries: DesktopRuntimeRegistry[] = [];
  afterEach(async () => {
    await Promise.all(registries.splice(0).map((registry) => registry.dispose()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    vi.clearAllMocks();
  });

  async function setup() {
    const dataRoot = await mkdtemp("/tmp/actspace-fallback-");
    roots.push(dataRoot);
    // `<dataRoot>/harness/state/approved.json` (@actspace/boot): two custom levels, neither with Host changes.
    await mkdir(join(dataRoot, "harness", "state"), { recursive: true });
    await writeFile(join(dataRoot, "harness", "state", "approved.json"), JSON.stringify({
      schemaVersion: 1, fallbacks: [],
      approved: { commit: "c-approved", hostDigest: "h", bundles: {}, hostEntries: [] },
      lastGood: { commit: "c-good", hostDigest: "h", bundles: {}, hostEntries: [] },
    }));
    const runtime = await import("@actspace/runtime");
    const module = { launchWithFallback: runtime.launchWithFallback, deliverRestartNotices: runtime.deliverRestartNotices } as unknown as RuntimeModule;
    const registry = new DesktopRuntimeRegistry({ roots: { dataRoot, workspaceRoot: join(dataRoot, "w"), defaultWorkspaceRoot: join(dataRoot, "w") }, loadModule: async () => module } as unknown as DesktopRuntimeRegistryOptions);
    registries.push(registry);
    return registry;
  }

  it("a level whose Host does not start is recorded, and the next level starts", async () => {
    const registry = await setup();
    const levels: string[] = [];
    bootDesktopRuntime.mockImplementation(async (options: { launch: { launch: { level: string } } }) => {
      levels.push(options.launch.launch.level);
      if (options.launch.launch.level === "approved") throw new Error("custom.my-chat apply failed: boom");
      return booted();
    });
    await registry.boot();
    expect(levels).toEqual(["approved", "last-good"]);
    const status = registry.status();
    expect(status).toMatchObject({ ready: true, error: null, level: "last-good" });
    expect(status.fallbacks).toEqual([expect.objectContaining({ commit: "c-approved", message: "custom.my-chat apply failed: boom" })]);
  }, 60_000);

  it("every level failing leaves the error for the UI", async () => {
    const registry = await setup();
    bootDesktopRuntime.mockImplementation(async (options: { launch: { launch: { level: string } } }) => { throw new Error(`level ${options.launch.launch.level} broken`); });
    await expect(registry.boot()).rejects.toThrow("level builtin broken");
    expect(bootDesktopRuntime).toHaveBeenCalledTimes(3);
    expect(registry.status()).toMatchObject({ ready: false, error: "level builtin broken", level: null });
  }, 60_000);

  it("reads the mounted context bundles through the typed Profile service", async () => {
    const registry = await setup();
    const bundles = [{ name: "skill-help", order: 0, files: [] }];
    bootDesktopRuntime.mockResolvedValue(booted(bundles));
    expect(registry.contextTextBundles()).toEqual([]);
    await registry.boot();
    expect(registry.contextTextBundles()).toBe(bundles);
  }, 60_000);
});
