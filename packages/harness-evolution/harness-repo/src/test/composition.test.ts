import type { CompositionEntry } from "@actspace/bundle";
import { entryId, pluginId, serviceId, type PluginArtifact, type PluginBehaviorDescriptor, type PluginManifest } from "@actspace/cordis-adapter";
import type { HarnessCompatibilityHost, ResolvedComposition } from "@actspace/composition";
import { describe, expect, it } from "vitest";
import { changedEntries, changedHostEntries, checkComposition, classifyEffective, resolveComposition, settleArtifactChanges, touchedParts, type CustomEntry, type EffectiveContext } from "../composition.js";
import type { CustomPluginManifest, HarnessProfile } from "../contracts.js";
import type { BundleContent } from "../read.js";

// ── A small built-in Harness: a kernel artifact (agent-factory, tools-runtime) and one tool plugin. ──

type Row = { id: string; provides: string[]; injects: string[] };
function behavior(row: Row, module: string): PluginBehaviorDescriptor {
  return {
    entryId: entryId(row.id), module, required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null,
    provides: row.provides.map(serviceId), injects: row.injects.map(serviceId),
    contracts: { services: { provides: row.provides.map((id) => ({ id, version: 1 })), requires: row.injects.map((id) => ({ id, version: 1 })) }, events: { provides: [], requires: [] } },
  };
}
function artifact(id: string, plugin: PluginManifest): PluginArtifact {
  return { artifactId: id, root: "", manifest: { schemaVersion: 1, plugin, files: [], sharedModules: [] } };
}
const KERNEL_ROWS: Row[] = [
  { id: "agent-factory", provides: ["actspace.agent.factory"], injects: ["tools.runtime"] },
  { id: "tools-runtime", provides: ["tools.runtime"], injects: [] },
];
const kernel: PluginManifest = {
  schemaVersion: 1, pluginId: pluginId("actspace.default-harness"), version: "1", name: "kernel", runtimeContract: "actspace.runtime.v2",
  source: { kind: "builtin", reference: "builtin:kernel" }, codecs: [], behaviors: KERNEL_ROWS.map((row) => behavior(row, `./${row.id}.js`)),
  contributions: { services: KERNEL_ROWS.flatMap((row) => row.provides), events: [], contributions: [] },
};
const fsRow: Row = { id: "filesystem-read", provides: ["tools.filesystem-read"], injects: ["tools.runtime"] };
const fsRead: PluginManifest = {
  schemaVersion: 1, pluginId: pluginId("actspace.filesystem-read"), version: "2.0.0", name: "fs", runtimeContract: "actspace.runtime.v2",
  source: { kind: "builtin", reference: "builtin:actspace.filesystem-read" }, codecs: [], behaviors: [behavior(fsRow, "./plugin.js")],
  contributions: { services: ["tools.filesystem-read"], events: [], contributions: ["read_file"], tools: ["read_file"] },
};
const BASE_ARTIFACTS = [artifact("sha256-kernel", kernel), artifact("sha256-fs", fsRead)];
function entry(row: Row, manifest: PluginManifest, artifactId: string): CompositionEntry {
  return { entryId: row.id, artifactId, pluginId: manifest.pluginId, pluginVersion: manifest.version, module: `./${row.id}.js`, required: true, enabled: true, config: {}, requiredCapabilities: [], optionalCapabilities: [], provides: row.provides, injects: row.injects, frontendRequired: false, provenance: manifest.source.reference, state: "candidate" };
}
const BASE: ResolvedComposition = {
  schemaVersion: 1, profileId: "default", bundles: [], manifests: [kernel, fsRead],
  entries: [...KERNEL_ROWS.map((row) => entry(row, kernel, "sha256-kernel")), entry(fsRow, fsRead, "sha256-fs")],
  patchResults: [], hostCapabilities: [], warnings: [], config: {}, digest: "base",
};
const HOST: HarnessCompatibilityHost = { services: [], events: [], sharedModules: [], codecArtifacts: [] };
const BUILTIN = { harness: ["agent-factory", "tools-runtime", "filesystem-read", "llm-service"], host: ["side-chat", "llm-service"] };

function manifest(bundle: string, dir: string, extra: Partial<CustomPluginManifest> = {}): CustomPluginManifest {
  return { id: `custom.${bundle}.${dir}`, title: dir, description: dir, host: { required: [], optional: [] }, injects: ["tools.runtime"], contributions: { services: [], tools: [`${dir.replace(/-/g, "_")}`], events: [] }, ...extra };
}
function bundle(name: string, patch: BundleContent["patch"], plugins: CustomPluginManifest[]): [string, BundleContent] {
  return [name, {
    package: { name, version: "0.1.0", description: name, type: "module" }, patch, files: [],
    plugins: new Map(plugins.map((m) => { const dir = m.id.split(".").pop()!; return [dir, { dir, manifest: m, entry: "plugin.ts", files: ["manifest.json", "plugin.ts"] }]; })),
  }];
}
const profile = (bundles: string[], overrides: HarnessProfile["overrides"] = []): HarnessProfile => ({ bundles, overrides });

function check(bundles: Map<string, BundleContent>, prof: HarnessProfile) {
  const resolved = resolveComposition({ builtin: BUILTIN, profile: prof, bundles });
  if (!resolved.ok) return { resolved, checked: undefined };
  return { resolved, checked: checkComposition({ base: { composition: BASE, artifacts: BASE_ARTIFACTS }, patches: resolved.value, host: HOST }) };
}

describe("resolveComposition + checkComposition", () => {
  it("inserts a custom tool plugin", () => {
    const { resolved, checked } = check(new Map([bundle("weather", [{ insert: { id: "weather-tools", plugin: "./plugins/weather-tools" } }], [manifest("weather", "weather-tools")])]), profile(["weather"]));
    expect(resolved.ok && resolved.value.harness.operations.map((op) => op.kind)).toEqual(["insert"]);
    expect(resolved.ok && resolved.value.artifacts.map((item) => item.artifactId)).toEqual(["preview:weather"]);
    expect(checked?.ok).toBe(true);
    if (checked?.ok) expect(checked.composition.entries.find((item) => item.entryId === "weather-tools")).toMatchObject({ pluginId: "custom.weather", manifestEntryId: "custom.weather.weather-tools", artifactId: "preview:weather" });
  });

  it("replaces a built-in Harness entry in place and routes Host targets to the Host patch", () => {
    const replacement = manifest("mine", "filesystem-read", { contributions: { services: ["tools.filesystem-read"], tools: ["read_file"], events: [] } });
    const { resolved, checked } = check(new Map([bundle("mine", [{ replace: { target: "filesystem-read", plugin: "./plugins/filesystem-read" } }, { disable: "side-chat" }, { config: { target: "llm-service", config: { x: 1 } } }], [replacement])]), profile(["mine"]));
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.harness.operations.map((op) => [op.kind, "target" in op ? op.target : ""])).toEqual([["replace", "filesystem-read"], ["replace-config", "llm-service"]]);
    expect(resolved.value.host.operations.map((op) => [op.kind, "target" in op ? op.target : ""])).toEqual([["disable", "side-chat"]]);
    // llm-service is carried by both sides, so its config change goes to the Harness copy only; the Host's stays built-in.
    // llm-service is not in this small base composition, so applying the patch names it.
    expect(checked?.ok === false && checked.failures[0]?.message).toContain("llm-service");
    const harnessOnly = check(new Map([bundle("mine", [{ replace: { target: "filesystem-read", plugin: "./plugins/filesystem-read" } }], [replacement])]), profile(["mine"]));
    expect(harnessOnly.checked?.ok && harnessOnly.checked.composition.entries.find((item) => item.entryId === "filesystem-read")?.pluginId).toBe("custom.mine");
  });

  it("rejects a replace target that does not exist, listing the existing ids", () => {
    const { resolved } = check(new Map([bundle("b", [{ replace: { target: "no-such", plugin: "./plugins/p" } }], [manifest("b", "p")])]), profile(["b"]));
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.failures[0]).toMatchObject({ file: "bundles/b/patch.yml", message: expect.stringContaining("no-such") });
      expect(resolved.failures[0]!.nextStep).toContain("filesystem-read");
    }
  });

  it("rejects an insert whose id is taken", () => {
    const { resolved } = check(new Map([bundle("b", [{ insert: { id: "filesystem-read", plugin: "./plugins/p" } }], [manifest("b", "p")])]), profile(["b"]));
    expect(!resolved.ok && resolved.failures[0]?.judgement).toContain("replace");
  });

  it("accepts an obsolete browser opt-out without relaxing other target checks", () => {
    expect(check(new Map(), profile([], [{ disable: "browser-tools" }])).resolved.ok).toBe(true);
    expect(check(new Map(), profile([], [{ disable: "unknown-tools" }])).resolved.ok).toBe(false);
    expect(check(new Map(), profile([], [{ config: { target: "browser-tools", config: {} } }])).resolved.ok).toBe(false);
  });

  it("names the missing service and every plugin depending on it when tools-runtime is disabled", () => {
    const { checked } = check(new Map(), profile([], [{ disable: "tools-runtime" }]));
    expect(checked?.ok).toBe(false);
    if (checked && !checked.ok) {
      const failure = checked.failures.find((item) => item.message.includes("tools.runtime"));
      expect(failure?.judgement).toContain("agent-factory");
      expect(failure?.judgement).toContain("filesystem-read");
      expect(failure?.judgement).toContain("tools-runtime");
    }
  });

  it("names the tool and both plugins on a tool-name conflict", () => {
    const clash = manifest("b", "reader", { contributions: { services: [], tools: ["read_file"], events: [] } });
    const { checked } = check(new Map([bundle("b", [{ insert: { id: "reader", plugin: "./plugins/reader" } }], [clash])]), profile(["b"]));
    expect(checked?.ok).toBe(false);
    if (checked && !checked.ok) expect(checked.failures[0]).toMatchObject({ message: expect.stringContaining("read_file"), judgement: expect.stringMatching(/filesystem-read.*reader/) });
  });
});

describe("changedEntries", () => {
  it("finds added, removed, artifact and config changes", () => {
    const a = BASE.entries;
    const b = [
      { ...a[0]!, config: { x: 1 } },
      { ...a[1]!, enabled: false, state: "skipped" as const },
      { ...a[2]!, artifactId: "sha256-other" },
      { ...a[2]!, entryId: "new-one" },
    ];
    expect(changedEntries(a, b)).toEqual([
      { entryId: "agent-factory", side: "harness", change: "config" },
      { entryId: "filesystem-read", side: "harness", change: "artifact" },
      { entryId: "new-one", side: "harness", change: "added" },
      { entryId: "tools-runtime", side: "harness", change: "removed" },
    ]);
  });

  it("finds Host entries whose operations changed", () => {
    expect(changedHostEntries({ id: "a", provenance: "", operations: [] }, { id: "b", provenance: "", operations: [{ id: "x", kind: "disable", target: "side-chat" }] })).toEqual([{ entryId: "side-chat", side: "host", change: "added" }]);
  });
});

describe("classifyEffective", () => {
  const tool: CompositionEntry = { ...BASE.entries[2]!, entryId: "weather-tools", provides: [], injects: ["tools.runtime"] };
  const provider: CompositionEntry = { ...BASE.entries[2]!, entryId: "geo", provides: ["geo.lookup"], injects: [] };
  const consumer: CompositionEntry = { ...BASE.entries[2]!, entryId: "map-tools", provides: [], injects: ["geo.lookup"] };
  const context = (extra: Partial<EffectiveContext> = {}): EffectiveContext => ({
    before: BASE.entries, after: [...BASE.entries, tool, provider, consumer],
    kernelEntries: new Set(["agent-factory", "tools-runtime"]), contextSourceEntries: new Set(["ctx-source"]), selfEntries: new Set(["plugin-manager"]), ...extra,
  });
  const one = (entryId: string, side: "harness" | "host" = "harness") => classifyEffective([{ entryId, side, change: "artifact" }], context()).effective;

  it("uses the slowest timing per rule", () => {
    expect(one("weather-tools")).toBe("next-step");
    expect(one("side-chat", "host")).toBe("restart");
    expect(one("tools-runtime")).toBe("idle");
    expect(one("geo")).toBe("idle");
    expect(one("ctx-source")).toBe("idle");
    expect(one("plugin-manager")).toBe("idle");
    // A replaced kernel entry is still a kernel change.
    expect(one("agent-factory")).toBe("idle");
    const mixed = classifyEffective([{ entryId: "weather-tools", side: "harness", change: "added" }, { entryId: "side-chat", side: "host", change: "removed" }], context());
    expect(mixed.effective).toBe("restart");
    expect(mixed.entries.map((item) => item.reason)).toEqual(["工具插件，原地替换", "Host 插件，重启应用后加载"]);
  });
});

describe("settleArtifactChanges", () => {
  const custom = (entryId: string, bundle: string, side: "harness" | "host"): CustomEntry => ({ entryId, bundle, side, kind: "replace", plugin: {} as CustomEntry["plugin"] });
  const owners = [custom("context-rules", "my-kernel", "harness"), custom("side-chat", "my-chat", "host")];
  const compared = [
    { entryId: "context-rules", side: "harness" as const, change: "artifact" as const },
    { entryId: "side-chat", side: "host" as const, change: "artifact" as const },
    { entryId: "weather", side: "harness" as const, change: "added" as const },
  ];

  it("drops the stand-in artifact change of a custom entry whose bundle has no changed file", () => {
    const touched = touchedParts(["bundles/my-kernel/plugins/context-rules/src/source.ts"]);
    expect(settleArtifactChanges(compared, owners, touched)).toEqual([compared[0], compared[2]]);
  });

  it("keeps a Host entry whose bundle changed", () => {
    expect(settleArtifactChanges(compared, owners, touchedParts(["bundles/my-chat/plugins/side-chat/src/plugin.ts"])).map((item) => item.entryId)).toEqual(["side-chat", "weather"]);
  });

  it("keeps everything when harness.yml changes more than which bundles are enabled", () => {
    const profile = (bundles: string[], overrides: never[] = []) => ({ bundles, overrides });
    expect(touchedParts(["harness.yml"], { before: profile(["a", "b"]), after: profile(["a", "b", "c"]) }).profile).toBe(false);
    expect(touchedParts(["harness.yml"], { before: profile(["a", "b"]), after: profile(["b", "a"]) }).profile).toBe(true);
    expect(touchedParts(["harness.yml"]).profile).toBe(true);
    expect(settleArtifactChanges(compared, owners, touchedParts(["harness.yml"]))).toEqual(compared);
  });
});
