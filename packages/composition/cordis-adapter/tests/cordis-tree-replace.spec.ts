import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { afterEach, expect, it } from "vitest";
import { createCordisRoot } from "../src/cordis-root.js";
import { mountIsolatedCordisTree, type IsolatedCordisEntry } from "../src/cordis-tree.js";
import { defineBuiltinPluginManifest, importArtifactModule, publishPluginArtifact } from "../src/index.js";

// Probe A (plan T0.5): replace one Harness entry inside a mounted tree; failures restore the old plugin.
type Tool = (input?: unknown) => Promise<string>;
type Registry = { register(name: string, tool: Tool): () => void; call(name: string, input?: unknown): Promise<string>; has(name: string): boolean };

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function host() {
  stops().length = 0;
  const root = await createCordisRoot();
  cleanup.push(() => root.dispose());
  const tools = new Map<string, Tool>();
  const registry: Registry = {
    register(name, tool) { tools.set(name, tool); return () => { if (tools.get(name) === tool) tools.delete(name); }; },
    call(name, input) { const tool = tools.get(name); if (!tool) throw new Error(`no tool ${name}`); return tool(input); },
    has(name) { return tools.has(name); },
  };
  const ctx = root.context as Context;
  ctx.provide("probe.tools", registry);
  return { ctx, registry };
}

/** Publishes a tool plugin as an artifact at its own path and imports it, as the real build does. */
async function artifact(label: string, body: string) {
  const root = await mkdtemp(join(tmpdir(), "actspace-replace-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const sourceRoot = join(root, "source");
  await mkdir(sourceRoot);
  await writeFile(join(sourceRoot, "plugin.mjs"), body);
  const plugin = defineBuiltinPluginManifest({ pluginId: `fixture.${label}`, version: "1", name: label, entry: { entryId: label, behavior: "./plugin.mjs" }, host: { required: [], optional: [] }, frontend: null, contributions: { services: [], tools: [], prompts: [], events: [] } });
  const published = await publishPluginArtifact({ sourceRoot, artifactRoot: join(root, "artifacts"), plugin, files: ["plugin.mjs"] });
  return importArtifactModule(published, "./plugin.mjs");
}

const toolPlugin = (tool: string, result: string, extra = "") => `
export const inject = ["probe.tools"];
globalThis.__probeStops ??= [];
export function apply(ctx) {
  ${extra}
  const off = ctx.get("probe.tools").register(${JSON.stringify(tool)}, async (input) => { if (input && input.wait) await input.wait; return ${JSON.stringify(result)}; });
  ctx.effect(() => () => { off(); globalThis.__probeStops.push(${JSON.stringify(result)}); });
}`;

const stops = () => (globalThis as { __probeStops?: string[] }).__probeStops ??= [];
const entry = (id: string, module: unknown): IsolatedCordisEntry => ({ id, module, config: {}, provides: [], injects: ["probe.tools"] });


it("replaces a mounted entry with a new artifact; the old cleanup runs once", async () => {
  const { ctx, registry } = await host();
  const v1 = await artifact("a1", toolPlugin("probe_tool", "v1"));
  const v2 = await artifact("a2", toolPlugin("probe_tool", "v2"));
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [entry("a", v1)] });
  cleanup.push(() => tree.dispose());
  expect(await registry.call("probe_tool")).toBe("v1");
  await tree.replace([{ id: "a", next: entry("a", v2) }]);
  expect(await registry.call("probe_tool")).toBe("v2");
  expect(stops()).toEqual(["v1"]);
});

it("a failing apply rejects and keeps the old tool", async () => {
  const { ctx, registry } = await host();
  const v1 = await artifact("b1", toolPlugin("probe_tool", "v1"));
  const broken = await artifact("b2", toolPlugin("probe_tool", "v2", 'throw new Error("v2 apply failed");'));
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [entry("a", v1)] });
  cleanup.push(() => tree.dispose());
  await expect(tree.replace([{ id: "a", next: entry("a", broken) }])).rejects.toThrow("v2 apply failed");
  expect(await registry.call("probe_tool")).toBe("v1");
});

it("replacing A and B together: B fails, A is restored to v1 too", async () => {
  const { ctx, registry } = await host();
  const a1 = await artifact("c1", toolPlugin("tool_a", "a1"));
  const a2 = await artifact("c2", toolPlugin("tool_a", "a2"));
  const b1 = await artifact("c3", toolPlugin("tool_b", "b1"));
  const b2 = await artifact("c4", toolPlugin("tool_b", "b2", 'throw new Error("b2 apply failed");'));
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [entry("a", a1), entry("b", b1)] });
  cleanup.push(() => tree.dispose());
  await expect(tree.replace([{ id: "a", next: entry("a", a2) }, { id: "b", next: entry("b", b2) }])).rejects.toThrow("b2 apply failed");
  expect(await registry.call("tool_a")).toBe("a1");
  expect(await registry.call("tool_b")).toBe("b1");
  // A later replacement still works after the rollback.
  await tree.replace([{ id: "a", next: entry("a", a2) }]);
  expect(await registry.call("tool_a")).toBe("a2");
  expect(await registry.call("tool_b")).toBe("b1");
});

it("a call in flight on v1 returns normally across the replacement", async () => {
  const { ctx, registry } = await host();
  const v1 = await artifact("d1", toolPlugin("probe_tool", "v1"));
  const v2 = await artifact("d2", toolPlugin("probe_tool", "v2"));
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [entry("a", v1)] });
  cleanup.push(() => tree.dispose());
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const inFlight = registry.call("probe_tool", { wait });
  await tree.replace([{ id: "a", next: entry("a", v2) }]);
  // The loader disposes v1 before starting v2; it does not wait for calls already running.
  expect(stops()).toEqual(["v1"]);
  release();
  expect(await inFlight).toBe("v1");
  expect(await registry.call("probe_tool")).toBe("v2");
});

it("adds and removes entries in place, leaving unchanged entries running", async () => {
  const { ctx, registry } = await host();
  let starts = 0;
  const stable = { inject: ["probe.tools"], apply(inner: Context) { starts += 1; inner.provide("probe.stable", {}); } };
  const extra = await artifact("e1", toolPlugin("extra_tool", "extra"));
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [{ ...entry("stable", stable), provides: ["probe.stable"] }] });
  cleanup.push(() => tree.dispose());
  const held = tree.getService("probe.stable");
  await tree.replace([{ id: "extra", next: entry("extra", extra) }]);
  expect(await registry.call("extra_tool")).toBe("extra");
  await tree.replace([{ id: "extra" }]);
  expect(registry.has("extra_tool")).toBe(false);
  expect(starts).toBe(1);
  expect(tree.getService("probe.stable")).toBe(held);
});

it("an added entry that provides a new service stays isolated from the Host", async () => {
  const { ctx } = await host();
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [] });
  cleanup.push(() => tree.dispose());
  await tree.replace([{ id: "svc", next: { id: "svc", module: { apply(inner: Context) { inner.provide("probe.added", { ok: true }); } }, config: {}, provides: ["probe.added"], injects: [] } }]);
  expect(tree.getService("probe.added")).toEqual({ ok: true });
  expect(ctx.get("probe.added")).toBeUndefined();
});

it("an added entry that provides a service and fails to start leaves the existing services reachable", async () => {
  const { ctx } = await host();
  const stable = { apply(inner: Context) { inner.provide("probe.stable", { ok: "stable" }); } };
  const tree = await mountIsolatedCordisTree({ parent: ctx, sharedServices: ["probe.tools"], entries: [{ id: "stable", module: stable, config: {}, provides: ["probe.stable"], injects: [] }] });
  cleanup.push(() => tree.dispose());
  const broken = { apply() { throw new Error("added apply failed"); } };
  await expect(tree.replace([{ id: "added", next: { id: "added", module: broken, config: {}, provides: ["probe.added"], injects: [] } }])).rejects.toThrow("added apply failed");
  expect(tree.getService("probe.added")).toBeUndefined();
  expect(tree.getService("probe.stable")).toEqual({ ok: "stable" });
  expect(ctx.get("probe.added")).toBeUndefined();
});
