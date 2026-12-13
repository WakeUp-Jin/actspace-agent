import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCordisRoot, defineBuiltinPluginManifest, publishPluginArtifact } from "@actspace/cordis-adapter";
import { afterEach, describe, expect, it } from "vitest";
import { bootDshCordis } from "../src/index.js";

// Probe B (plan T0.6): a Host Include can disable a builtin row and load a replacement from an artifact `file:` URL.
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const provider = (value: string, extra = "") => `
export const name = "probe-a";
export function apply(ctx) {
  ${extra}
  ctx.provide("probe.a", { value: ${JSON.stringify(value)} });
  ctx.effect(() => () => { (globalThis.__probeBStops ??= []).push(${JSON.stringify(value)}); });
}`;
const consumer = `
export const name = "probe-b";
export const inject = ["probe.a"];
export function apply(ctx) {
  ctx.provide("probe.b", { seen: ctx.get("probe.a").value });
  ctx.effect(() => () => { (globalThis.__probeBStops ??= []).push("consumer"); });
}`;

async function fixture(replacement: string) {
  const root = await mkdtemp(join(tmpdir(), "actspace-dsh-replace-"));
  roots.push(root);
  const host = join(root, "host");
  await mkdir(host);
  await writeFile(join(host, "a.mjs"), provider("builtin"));
  await writeFile(join(host, "b.mjs"), consumer);
  await writeFile(join(host, "cordis.yml"), "- id: probe-a\n  name: ./a.mjs\n- id: probe-b\n  name: ./b.mjs\n  inject: [probe.a]\n");
  const source = join(root, "source");
  await mkdir(source);
  await writeFile(join(source, "plugin.mjs"), replacement);
  const plugin = defineBuiltinPluginManifest({ pluginId: "custom.probe.probe-a", version: "1", name: "probe-a", entry: { entryId: "probe-a-custom", behavior: "./plugin.mjs" }, host: { required: [], optional: [] }, frontend: null, contributions: { services: ["probe.a"], tools: [], prompts: [], events: [] } });
  const artifact = await publishPluginArtifact({ sourceRoot: source, artifactRoot: join(root, "artifacts"), plugin, files: ["plugin.mjs"] });
  return { configPath: join(host, "cordis.yml"), url: pathToFileURL(join(artifact.root, "plugin.mjs")).href, artifact, host };
}

const stops = () => (globalThis as { __probeBStops?: string[] }).__probeBStops ??= [];

describe("Host entry replaced by an artifact", () => {
  it("disables the builtin row and loads the inserted file: entry; the dependent sees the new value", async () => {
    stops().length = 0;
    const { configPath, url, artifact } = await fixture(provider("custom"));
    const boot = await bootDshCordis({
      configPath,
      requiredServices: ["probe.a", "probe.b"],
      transportPatches: [{ id: "probe-a", disabled: true }, { insert: [{ id: "probe-a-custom", name: url }] }],
      artifacts: [artifact],
    });
    expect(boot.context.get?.("probe.a")).toEqual({ value: "custom" });
    expect(boot.context.get?.("probe.b")).toEqual({ seen: "custom" });
    await boot.dispose();
    expect(stops()).not.toContain("builtin");
    // The config file on disk is untouched: patches are startup-only.
    expect(await readFile(configPath, "utf8")).not.toContain("probe-a-custom");
  });

  it("reports both preparation and root cleanup failures before returning a root", async () => {
    const { configPath } = await fixture(provider("custom"));
    const root = await createCordisRoot();
    const startup = Error("prepare");
    const cleanup = Error("cleanup");
    await expect(bootDshCordis({
      configPath, prepare() { throw startup; },
      createRoot: async () => ({...root, async dispose() { await root.dispose(); throw cleanup; }}),
    })).rejects.toMatchObject({name:"StartupCleanupError", cause:startup, errors:[startup, cleanup]});
  });

  it("fails startup when the inserted entry throws, and cleans up what was mounted", async () => {
    stops().length = 0;
    const { configPath, url, artifact } = await fixture(provider("custom", 'throw new Error("custom apply failed");'));
    await expect(bootDshCordis({
      configPath,
      binName: "probe",
      requiredServices: ["probe.a", "probe.b"],
      transportPatches: [{ id: "probe-a", disabled: true }, { insert: [{ id: "probe-a-custom", name: url }] }],
      artifacts: [artifact],
    })).rejects.toThrow(/probe: Cordis startup failed.*custom apply failed/s);
    expect(stops()).not.toContain("consumer");
  });

  it("refuses an inserted row that is not a module of a selection artifact, or whose artifact no longer verifies", async () => {
    const { configPath, url, artifact, host } = await fixture(provider("custom"));
    const boot = (insert: { id: string; name: string }, artifacts = [artifact], disable = "probe-a") => bootDshCordis({ configPath, transportPatches: [{ id: disable, disabled: true }, { insert: [insert] }], artifacts });
    await expect(boot({ id: "probe-a-custom", name: pathToFileURL(join(host, "a.mjs")).href })).rejects.toThrow(/loads file:.*a\.mjs, which is not a module file of any artifact in this selection/s);
    await expect(boot({ id: "probe-a-custom", name: url }, [])).rejects.toThrow(/not a module file of any artifact in this selection \(none\)/);
    await expect(boot({ id: "probe-b", name: url })).rejects.toThrow(/reuses the id of a row/);
    await expect(boot({ id: "probe-a-custom", name: url }, [artifact], "nope")).rejects.toThrow(/switches off "nope", which is not a row/);
    await writeFile(join(artifact.root, "plugin.mjs"), provider("tampered"));
    await expect(boot({ id: "probe-a-custom", name: url })).rejects.toThrow(/artifact sha256-[0-9a-f]+ failed verification: Artifact integrity mismatch/);
  });
});
