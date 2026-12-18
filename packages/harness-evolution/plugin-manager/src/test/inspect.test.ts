import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StartupReport } from "@actspace/harness-control";
import type { ContextTextEntryDetail } from "@actspace/shared";
import { createAgentConfig, harnessPaths, runGit } from "@actspace/harness-repo";
import { afterEach, describe, expect, it } from "vitest";
import { pluginsView, type InspectEditsView, type InspectHistoryView, type InspectOverview, type InspectPluginsView, type InspectResult, type InspectRuntimeView, type PluginsInput } from "../inspect.js";
import { BASE, BUILTIN, cleanTempDirs, FS_READ_MANIFEST, SOURCES_ROOT, TYPES_ROOT } from "./fixtures.js";
import { checkoutEdit, copyEdit, setup } from "./edits-fixture.js";

afterEach(cleanTempDirs);

function as<Q extends InspectResult["query"]>(result: InspectResult, query: Q): Extract<InspectResult, { query: Q }> {
  if (result.query !== query) throw new Error(`expected ${query}, got ${result.query}`);
  return result as Extract<InspectResult, { query: Q }>;
}
const find = (view: InspectPluginsView, group: string, id: string) => view.groups.find((item) => item.name === group)?.plugins.find((item) => item.id === id);

const inspection = { appVersion: "9.9.9", docsRoot: "/app/skills/actspace-docs" };

describe("harness_inspect", () => {
  it("a fresh Host can inspect built-ins and empty history before the first edit creates a repository", async () => {
    const t = await setup();
    const dataRoot = join(t.dataRoot, "新用户");
    const { repo } = harnessPaths(dataRoot);
    const edits = t.another({ dataRoot });
    try {
      await edits.open();
      const plugins = as(await edits.inspect({ query: "plugins" }), "plugins");
      expect(find(plugins, "内置", "filesystem-read")).toBeDefined();
      expect(await edits.inspect({ query: "runtime" })).toMatchObject({ mainCommit: null, unapproved: null });
      expect(await edits.inspect({ query: "history" })).toMatchObject({ commits: [], archived: [] });
      expect(existsSync(repo)).toBe(false);
      await edits.start({ name: "first", purpose: "第一次修改", sessionId: "s" });
      expect(existsSync(join(repo, ".git"))).toBe(true);
      expect(await edits.inspect({ query: "runtime" })).toMatchObject({ mainCommit: expect.any(String) });
    } finally {
      await edits.close();
      await t.edits.close();
    }
  }, 60_000);

  it("entries returns the full mounted rows rather than rebuilding them from repository state", async () => {
    const t = await setup();
    const edits = t.another({ harness: { ...t.harness, running: () => BASE.composition } });
    const view = as(await edits.inspect({ query: "entries" }), "entries");
    expect(view.entries).toEqual(BASE.composition.entries);
    expect(view.entries[0]).toMatchObject({ artifactId: expect.any(String), module: expect.any(String), config: expect.any(Object), provides: expect.any(Array), injects: expect.any(Array) });
  }, 60_000);

  it("overview: app version, bundle count, open edits and where the docs are", async () => {
    const t = await setup({ inspection });
    await t.edits.start({ name: "weather", purpose: "查天气", sessionId: "s1" });
    const view: InspectOverview = as(await t.edits.inspect(), "overview");
    expect(view).toMatchObject({ appVersion: "9.9.9", bundles: { enabled: 0, disabled: 0 }, edits: [{ name: "weather", purpose: "查天气", status: "编辑中" }], docs: "/app/skills/actspace-docs" });
    expect(view.next).toContain("plugins");
  }, 60_000);

  it("plugins: built-in group and each bundle; a replaced built-in names its replacement; dependents and timing per plugin", async () => {
    const t = await setup({ inspection, startup: () => ({ level: "approved", skipped: [] }) });
    await copyEdit(t.edits, "my-read");
    expect(await t.edits.submit("my-read", "改一行", {})).toMatchObject({ application: "applied" });
    const view: InspectPluginsView = as(await t.edits.inspect({ query: "plugins" }), "plugins");
    expect(view.groups.map((group) => group.name)).toEqual(["内置", "my-read"]);
    expect(view.profile).toEqual({ bundles: ["my-read"], overrides: 0 });
    expect(find(view, "内置", "filesystem-read")).toMatchObject({ state: "被替换", replacedBy: "my-read/filesystem-read", tools: ["read_file", "list_directory", "present"] });
    expect(find(view, "内置", "tools-runtime")).toMatchObject({ state: "运行中", provides: ["tools.runtime"], effective: "idle", effectiveReason: "内核插件" });
    expect(find(view, "内置", "tools-runtime")!.dependents).toContain("filesystem-read");
    expect(find(view, "my-read", "filesystem-read")).toMatchObject({ state: "运行中", source: "插件包 my-read", folder: "filesystem-read", pluginId: "custom.my-read", effective: "next-step", copy: { from: "filesystem-read", copiedVersion: "2.0.0", builtinVersion: "2.0.0", stale: false } });
    expect(JSON.stringify(view)).not.toContain("inputSchema");
  }, 60_000);

  it("plugins: a built-in plugin turned off by a bundle's patch.yml or by harness.yml names who did it", () => {
    const bundle = (disable: string) => ({ package: { name: "quiet", version: "0.1.0", description: "x", type: "module" as const }, patch: [{ disable }], plugins: new Map(), files: [] });
    const enabled = (ids: string[]) => BASE.composition.entries.map((entry) => ({ ...entry, enabled: !ids.includes(entry.entryId) }));
    const view = (repo: PluginsInput["repo"], off: string[]): InspectPluginsView => pluginsView({
      repo, commit: null, builtinEntries: BUILTIN, builtinManifests: new Map(), running: enabled(off), state: {} as never, startup: undefined, customDisabled: false,
      timing: { kernelEntries: new Set(), contextSourceEntries: new Set(), selfEntries: new Set() }, sourcesRoot: SOURCES_ROOT, repoRoot: "/repo", builtinEntryFile: () => undefined,
    });
    const viaBundle = view({ profile: { bundles: ["quiet"], overrides: [] }, bundles: new Map([["quiet", bundle("filesystem-read")]]), disabledBundles: [] } as never, ["filesystem-read"]);
    expect(find(viaBundle, "内置", "filesystem-read")).toMatchObject({ state: "未启用", disabledBy: "quiet" });
    expect(find(viaBundle, "内置", "tools-runtime")).not.toHaveProperty("disabledBy");

    const viaProfile = view({ profile: { bundles: ["quiet"], overrides: [{ disable: "filesystem-read" }] }, bundles: new Map([["quiet", { ...bundle("x"), patch: [] }]]), disabledBundles: [] } as never, ["filesystem-read"]);
    expect(find(viaProfile, "内置", "filesystem-read")).toMatchObject({ state: "未启用", disabledBy: "harness.yml" });

    // The bundle's name wins over harness.yml (it is applied first); a plugin that still runs is not marked.
    const both = view({ profile: { bundles: ["quiet"], overrides: [{ disable: "filesystem-read" }] }, bundles: new Map([["quiet", bundle("filesystem-read")]]), disabledBundles: [] } as never, []);
    expect(find(both, "内置", "filesystem-read")).toMatchObject({ state: "运行中" });
    expect(find(both, "内置", "filesystem-read")).not.toHaveProperty("disabledBy");
  });

  it("plugins + plugin: config, the whole manifest and the source location (the read-only copy for a built-in)", async () => {
    const t = await setup({ inspection, startup: () => ({ level: "approved", skipped: [] }) });
    await copyEdit(t.edits, "my-read");
    await t.edits.submit("my-read", "改一行", {});
    const builtin = as(await t.edits.inspect({ query: "plugins", plugin: "filesystem-read" }), "plugins").plugin!;
    expect(builtin.source).toBe("内置");
    expect(builtin.manifest).toMatchObject({ pluginId: FS_READ_MANIFEST.pluginId });
    expect(builtin.sourceLocation).toEqual({ root: join(SOURCES_ROOT, "filesystem-read"), entry: "src/plugin.ts", readOnly: true });
    const custom = as(await t.edits.inspect({ query: "plugins", plugin: "my-read/filesystem-read" }), "plugins").plugin!;
    expect(custom.source).toBe("插件包 my-read");
    expect(custom.manifest).toMatchObject({ copiedFrom: { plugin: "actspace.filesystem-read", version: "2.0.0" } });
    expect(custom.sourceLocation.root).toBe(join(t.repo, "bundles/my-read/plugins/filesystem-read"));
    expect(custom.config).toEqual({});
    await expect(t.edits.inspect({ query: "plugins", plugin: "nope" })).rejects.toThrow(/没有找到插件 nope.*filesystem-read/);
  }, 60_000);

  it("a bundle that failed to load this start shows why", async () => {
    let report: StartupReport = { level: "approved", skipped: [] };
    const t = await setup({ inspection, startup: () => report });
    await copyEdit(t.edits, "my-read");
    await t.edits.submit("my-read", "改一行", {});
    // As the next start would see it: the bundle was left out of `main`, so only the built-in plugins run.
    report = { level: "approved", skipped: [{ bundle: "my-read", message: "TypeError: x is not a function", stack: "TypeError: x is not a function\n    at apply (plugin.ts:3:1)" }] };
    const restarted = t.another({ harness: { ...t.harness, running: () => BASE.composition, startup: () => report } });
    const view = as(await restarted.inspect({ query: "plugins" }), "plugins");
    expect(find(view, "my-read", "filesystem-read")).toMatchObject({ state: "加载失败", failure: { message: "TypeError: x is not a function", stack: expect.stringContaining("plugin.ts:3:1") } });
    expect(view.groups.find((group) => group.name === "my-read")!.failure?.message).toBe("TypeError: x is not a function");
    expect(find(view, "内置", "filesystem-read")!.state).toBe("运行中");
  }, 60_000);

  it("a copy of an older built-in version is marked stale with both versions", async () => {
    const t = await setup({ inspection, startup: () => ({ level: "approved", skipped: [] }) });
    await copyEdit(t.edits, "my-read");
    await t.edits.submit("my-read", "改一行", {});
    const upgraded = t.another({ builtin: { sourcesRoot: SOURCES_ROOT, builtinManifests: new Map([["filesystem-read", { ...FS_READ_MANIFEST, version: "2.1.0" }]]) } });
    const view = as(await upgraded.inspect({ query: "plugins" }), "plugins");
    expect(find(view, "my-read", "filesystem-read")!.copy).toMatchObject({ copiedVersion: "2.0.0", builtinVersion: "2.1.0", stale: true, note: expect.stringContaining("2.1.0") });
  }, 60_000);

  it("runtime: paths, commits, this start's level, the last fallback, and commits on main nobody approved", async () => {
    const t = await setup({ inspection: { ...inspection, customDisabled: true }, startup: () => ({ level: "builtin", skipped: [] }) });
    const clean: InspectRuntimeView = as(await t.edits.inspect({ query: "runtime" }), "runtime");
    expect(clean).toMatchObject({ appVersion: "9.9.9", level: "builtin", customDisabled: true, unapproved: null, pending: null, lastFallback: null, mainCommit: t.initial });
    expect(clean.paths).toMatchObject({ home: join(t.dataRoot, "harness"), repo: t.repo, docs: "/app/skills/actspace-docs", sources: SOURCES_ROOT, types: TYPES_ROOT });
    await createAgentConfig(t.dataRoot, "agt_other", "guidance");
    expect(as(await t.edits.inspect({ query: "runtime" }), "runtime").unapproved).toBeNull();
    await writeFile(join(t.repo, "note.md"), "手改\n");
    await runGit(t.repo, ["add", "note.md"]);
    await runGit(t.repo, ["commit", "-m", "绕过流程"]);
    const dirty = as(await t.edits.inspect({ query: "runtime" }), "runtime");
    expect(dirty.unapproved).toMatchObject({ approvedCommit: null, commits: [expect.stringContaining("绕过流程")] });
    expect(dirty.unapproved!.mainCommit).not.toBe(t.initial);
  }, 60_000);

  it("edits: name, purpose, worktree, base commit, status, and how far behind main", async () => {
    const t = await setup({ inspection });
    const waiting = await checkoutEdit(t.edits, { name: "waiting", purpose: "以后再说", sessionId: "s1" });
    await copyEdit(t.edits, "my-read");
    await t.edits.submit("my-read", "改一行", {});
    const view: InspectEditsView = as(await t.edits.inspect({ query: "edits" }), "edits");
    expect(view.edits).toEqual([{ name: "waiting", purpose: "以后再说", worktree: waiting.record.worktree, baseCommit: t.initial, branch: waiting.record.branch, status: "editing", statusText: "编辑中", behindMain: 2 }]);
  }, 60_000);

  it("history: recent commits on main and discarded edits", async () => {
    const t = await setup({ inspection });
    await copyEdit(t.edits, "my-read");
    await t.edits.submit("my-read", "改一行", {});
    await t.edits.start({ name: "dropped", purpose: "试试", sessionId: "s1" });
    await t.edits.discard("dropped", "不需要了");
    const view: InspectHistoryView = as(await t.edits.inspect({ query: "history" }), "history");
    expect(view.commits[0]!.title).toContain("my-read");
    expect(view.archived.map((item) => item.name)).toEqual(["dropped"]);
  }, 60_000);
});

it("context query groups entries, accepts prefixes, and returns defaults/digest/variables/final text for an exact id", async () => {
  const t = await setup();
  t.texts.register({ id: "tool/read_file/description", text: "Read {{limit}} lines", variables: ["limit"], resident: true, owner: { kind: "builtin", pluginId: "read" } });
  t.texts.register({ id: "message/check", text: "check", variables: [], resident: false, owner: { kind: "builtin", pluginId: "check" } });
  const all = as(await t.edits.inspect({ query: "context" }), "context");
  expect(Object.keys(all.groups).sort()).toEqual(["message", "tool"]);
  expect(all.resident).toEqual({ used: 0, limit: 8000 });
  expect(Object.keys(as(await t.edits.inspect({ query: "context", entry: "tool/" }), "context").groups)).toEqual(["tool"]);
  const exact = as(await t.edits.inspect({ query: "context", entry: "tool/read_file/description" }), "context");
  expect(exact.entry).toMatchObject({ defaultText: "Read {{limit}} lines", finalText: "Read {{limit}} lines", variables: ["limit"], defaultDigest: expect.stringMatching(/^[a-f0-9]{12}$/) });
  expect(as(await t.edits.inspect({}), "overview").context).toMatchObject({ resident: { limit: 8000 } });
});

it("context inspection preserves bundle-add provenance and counts it without a replacement", async () => {
  const t = await setup();
  const entry: ContextTextEntryDetail = { id: "skills/new", owner: { kind: "bundle", bundle: "checks" }, resident: true, defaultLength: 0, defaultText: "", finalText: "new Skill", variables: [], residentDelta: 3, appendedBy: [], warnings: [], contributions: [{ bundle: "checks", mode: "skill-add", path: "context/skills/new/SKILL.md", text: "new Skill", active: true }] };
  const texts = { ...t.texts, entry: () => entry, list: () => [entry], snapshot: () => ({ ...t.texts.snapshot(), entries: [entry], resident: { used: 3, limit: 8000 } }) };
  const edits = t.another({ contextTexts: () => texts });
  const exact = as(await edits.inspect({ query: "context", entry: entry.id }), "context");
  expect(exact.entry).toEqual(entry);
  expect(exact.entry).not.toHaveProperty("defaultDigest");
  expect(exact.entry).not.toHaveProperty("replacedBy");
  expect(as(await edits.inspect(), "overview").context).toEqual({ modified: 1, resident: { used: 3, limit: 8000 } });
});

it("context detail, prefixes and overview read the Session Agent's table without leaking another Agent or the base", async () => {
  const t = await setup();
  const id = "tool/read_file/description";
  t.texts.register({ id, text: "base description", variables: [], resident: true, owner: { kind: "builtin", pluginId: "read" } });
  const base = t.texts.entry(id)!;
  const views = new Map(["agt_y", "agt_local"].map(agentId => {
    const entry: ContextTextEntryDetail = { ...base, finalText: `${base.finalText}\n\n${agentId} private text`, appendedBy: [agentId], residentDelta: 12,
      contributions: [{ bundle: agentId, mode: "append", path: "context/tool/read_file/description.md", text: `${agentId} private text`, active: true }] };
    return [agentId, { ...t.texts, list: () => [entry], entry: () => entry, snapshot: () => ({ ...t.texts.snapshot(), entries: [entry], resident: { used: 12, limit: 8000 } }) }] as const;
  }));
  const edits = t.another({
    agents: { targetOf: sessionId => ({ kind: "agent", agentId: sessionId }), exists: async () => true, create: async () => {} },
    inspectContextTexts: async agentId => agentId === undefined ? t.texts : views.get(agentId),
  });
  for (const agentId of views.keys()) {
    const scope = { sessionId: agentId };
    const exact = as(await edits.inspect({ query: "context", entry: id }, scope), "context");
    expect(exact.entry).toMatchObject({ finalText: expect.stringContaining(`${agentId} private text`), contributions: [{ bundle: agentId, active: true }] });
    expect(as(await edits.inspect({ query: "context", entry: "tool/" }, scope), "context").groups.tool).toEqual([views.get(agentId)!.entry(id)]);
    expect(as(await edits.inspect({}, scope), "overview").context).toEqual({ modified: 1, resident: { used: 12, limit: 8000 } });
  }
  expect(as(await edits.inspect({ query: "context", entry: id }), "context").entry).toEqual(base);
  expect(as(await edits.inspect(), "overview").context?.modified).toBe(0);
});

it("loads an Agent view on demand, even without a cached view", async () => {
  const t = await setup();
  const id = "tool/read_file/description";
  t.texts.register({ id, text: "private", variables: [], resident: true, owner: { kind: "builtin", pluginId: "read" } });
  const edits = t.another({ contextTexts: undefined, inspectContextTexts: async agent => agent === "agt_unloaded" ? t.texts : undefined });
  const result = await edits.inspect({ query: "context", entry: id }, { agentId: "agt_unloaded" });
  expect(as(result, "context").entry?.finalText).toBe("private");
});

it("missing Agent view resolver never leaks the base table", async () => {
  const t = await setup();
  t.texts.register({ id: "tool/read_file/description", text: "base only", variables: [], resident: true, owner: { kind: "builtin", pluginId: "read" } });
  // Also cover callers that have only the legacy Host registry and no Agent view resolver.
  for (const inspectContextTexts of [undefined, async () => undefined]) {
    const edits = t.another({ inspectContextTexts });
    await expect(edits.inspect({ query: "context" }, { agentId: "agt_unloaded" })).rejects.toThrow(/上下文文本登记表不可用/);
    const overview = as(await edits.inspect({}, { agentId: "agt_unloaded" }), "overview");
    expect(overview.context).toBeUndefined();
    expect(overview.contextUnavailable).toMatch(/上下文文本登记表不可用/);
  }
});
