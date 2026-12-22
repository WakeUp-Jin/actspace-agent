import { describe, expect, it } from "vitest";
import { DEFAULT_HARNESS_ENTRIES } from "../harness/default-harness-definition.js";
import { TRUSTED_LOADER_ENTRIES } from "../profiles/composition.js";
import { agentFormFor, MAIN_AGENT_FORM } from "../main-agent-form.js";
import { handExcludedToolNames, harnessEntriesOffByDefault, PLUGIN_CATALOG, pluginInstances, SEED_DISABLED_HARNESS_ENTRIES, SEED_DISABLED_HOST_ENTRIES, seedDisabledPlugins, PLUGIN_PACKAGES_OUTSIDE_DEFAULT, pluginCatalogEntry } from "../plugin-catalog.js";

const behavior = (id: string) => pluginCatalogEntry(id)!.manifest.behaviors[0];

/**
 * These derivations replaced hand-written tables. The expected values below were first asserted
 * against the old tables (`TRUSTED_LOADER_ENTRIES`, `DEFAULT_HARNESS_ENTRIES`,
 * and the entry-to-module map) and are kept as the pinned shape of the default composition.
 */
describe("plugin catalog", () => {
  it("derives the Host loader entries from the manifests (id, name, inject)", () => {
    const hostRows = PLUGIN_CATALOG.filter(entry => entry.loaders.includes("host"));
    expect(TRUSTED_LOADER_ENTRIES.map(entry => entry.id)).toEqual([
      "actspace-runtime", "settings", "connections", "workspace", "session-journal", "session-persistence", "session-jsonl", "session-projection", "session-runtime",
      "llm-service", "core-agent", "context-texts", "local-entrance", "roster", "space-board", "space", "space-entrance", "agent-runtime", "hand-service", "headless-runner", "agent-host", "english-learning", "session-transcript",
      "stats-read-model", "harness-evaluation", "harness-engineer",
      "subscription", "im-feishu", "im-schedule", "im-github", "im-email", "im-webhook",
    ]);
    expect(TRUSTED_LOADER_ENTRIES).toEqual(hostRows.map(entry => ({ id: entry.id, name: entry.module, inject: [...(behavior(entry.id).injects ?? [])] })));
    // Behavior rows moved into each Harness (V1-02 §5): the Host no longer loads them.
    for (const moved of ["session-checkpoint-policy", "todo-projection", "side-chat", "harness-engineer-prompt"]) expect(TRUSTED_LOADER_ENTRIES.map(entry => entry.id), moved).not.toContain(moved);
    for (const id of ["connections", "workspace"]) {
      expect(TRUSTED_LOADER_ENTRIES).toContainEqual({ id, name: `@actspace/${id}/plugin`, inject: ["actspace.host.methods", `actspace.host.${id}`] });
    }
    expect(TRUSTED_LOADER_ENTRIES).toContainEqual({ id: "context-texts", name: "@actspace/context-texts/plugin", inject: ["actspace.host.context-texts"] });
    expect(TRUSTED_LOADER_ENTRIES).toContainEqual({ id: "session-runtime", name: "@actspace/runtime/session", inject: ["actspace.host.session", "session.journal", "session.store", "session.projection"] });
  });

  it("derives the default Harness rows from the manifests", () => {
    expect(DEFAULT_HARNESS_ENTRIES.map(row => row[0])).toEqual([
      "session-checkpoint-policy", "llm-service", "todo-projection", "context-texts", "side-chat", "harness-engineer-prompt", "auto-review", "tools-approval", "sandbox", "sandbox-nono", "sandbox-seatbelt", "sandbox-windows", "sandbox-appcontainer", "tools-runtime", "context-files", "context-engine", "prompt-runtime",
      "context-assembly", "context-system", "context-rules", "context-skills", "context-runtime", "context-conversation", "context-tools", "context-background-tasks",
      "context-disclosure", "compaction-runtime", "filesystem-read", "filesystem-search", "filesystem-write", "web-tools", "deep-search", "remote-hand", "image-generation", "shell-tools", "pwsh-tools",
      "image-inspection", "document", "todo-tools", "browser-tools", "computer-use", "background-tasks", "subagent-tools", "subagent-codex", "subagent-claude-code", "stats-query", "plugin-manager", "space-tools", "space-remote", "agent-factory",
    ]);
    const rows = new Map(DEFAULT_HARNESS_ENTRIES.map(row => [row[0], row]));
    expect(rows.get("llm-service")).toEqual(["llm-service", ["llm.service", "llm.routes"], ["actspace.host.llm"]]);
    expect(rows.get("pwsh-tools")?.slice(0, 3)).toEqual(["pwsh-tools", ["tools.pwsh-tools"], ["tools.runtime", "actspace.host.background-tasks", "actspace.host.session"]]);
    expect(rows.get("shell-tools")).toEqual(["shell-tools", ["tools.shell-tools"], ["context.texts", "tools.runtime", "actspace.host.background-tasks", "actspace.host.session"], [{ id: "sandbox", fallback: "bash runs outside the sandbox after approval" }, { id: "actspace.host.process", fallback: "bash registers but reports the capability as unavailable" }]]);
    expect(rows.get("filesystem-read")).toEqual(["filesystem-read", ["tools.filesystem-read"], ["context.texts", "tools.runtime"], [{ id: "actspace.host.filesystem", fallback: "file tools register but report the capability as unavailable" }]]);
    expect(rows.get("deep-search")).toEqual(["deep-search", ["tools.deep-search"], ["context.texts", "tools.runtime"], [{ id: "actspace.host.tools.deep-search", fallback: "deep_search is not registered" }]]);
    expect(rows.get("remote-hand")).toEqual(["remote-hand", ["tools.remote-hand"], ["tools.runtime"], [{ id: "actspace.host.tools.remote-hand", fallback: "no remote tools are registered" }]]);
    expect(rows.get("document")).toEqual(["document", ["tools.document"], ["context.texts", "tools.runtime"], [{ id: "actspace.host.tools.document", fallback: "read_document is not registered" }]]);
    expect(rows.get("stats-query")).toEqual(["stats-query", [], ["tools.runtime", "stats.read-model"]]);
    expect(rows.get("todo-tools")).toEqual(["todo-tools", ["tools.todo"], ["tools.runtime", "session.runtime"]]);
    expect(rows.get("context-assembly")).toEqual(["context-assembly", ["context.assembly"], []]);
    expect(rows.get("context-system")).toEqual(["context-system", ["context.source.system"], ["context.assembly"]]);
    expect(rows.get("agent-factory")![2]).not.toContain("context.source.system");
    expect(rows.get("agent-factory")![2]).toContain("context.assembly");
    expect(rows.get("subagent-codex")).toEqual(["subagent-codex", ["tools.subagent-codex"], ["tools.runtime", "agent.registry", "actspace.host.subagents"]]);
    expect(rows.get("agent-factory")![1]).toEqual(["actspace.agent.factory", "agent.run-factory", "actspace.host-readable-files", "external-engine.availability"]);
  });

  it("uses package subpaths as load entries, with no build aliases", () => {
    expect(pluginCatalogEntry("agent-factory")!.module).toBe("@actspace/runtime/agent-factory");
    expect(pluginCatalogEntry("todo-tools")!.module).toBe("@actspace/tool-todo/plugin");
    expect(pluginCatalogEntry("todo-projection")!.module).toBe("@actspace/tool-todo/projection");
    for (const entry of PLUGIN_CATALOG) expect(entry.module, entry.id).toMatch(/^@actspace\/[a-z-]+\/[a-z-]+$/);
  });

  it("carries Harness behavior config in the manifest (context-files, context-assembly and browser-tools have one; the external subagents follow the session and have none)", () => {
    const configs: Record<string, unknown> = { "context-files": { bundles: [] }, "context-assembly": { required: ["system", "conversation"] }, "browser-tools": { disposeHost: false } };
    for (const entry of PLUGIN_CATALOG.filter(item => item.loaders.includes("harness"))) {
      expect(behavior(entry.id).config, entry.id).toEqual(configs[entry.id] ?? {});
    }
  });

  it("registers codecs only where the manifest declares one", () => {
    for (const entry of PLUGIN_CATALOG) expect(entry.codec !== undefined, entry.id).toBe(entry.manifest.codecs.length > 0);
  });

  it("says which rows load one copy and which one copy per Harness (V1-02 §5)", () => {
    expect(PLUGIN_CATALOG.filter(entry => pluginInstances(entry) === "per-harness").map(entry => entry.id)).toEqual(expect.arrayContaining(["context-texts", "session-checkpoint-policy", "todo-projection", "side-chat", "harness-engineer-prompt", "agent-factory", "tools-runtime"]));
    // Engine rows stay single (one journal codec, one store, one session runtime): V1-02 §5.
    for (const id of ["session-journal", "session-persistence", "session-runtime", "stats-read-model"]) expect(pluginInstances(pluginCatalogEntry(id)!), id).toBe("global");
    // A row loaded on both sides is per-Harness exactly when it says so.
    expect(pluginInstances(pluginCatalogEntry("llm-service")!)).toBe("global");
    expect(pluginInstances(pluginCatalogEntry("context-texts")!)).toBe("per-harness");
  });

  it("has unique ids, a display on every row consistent with its loaders, and unique outside-default packages", () => {
    expect(new Set(PLUGIN_CATALOG.map(entry => entry.id)).size).toBe(PLUGIN_CATALOG.length);
    for (const entry of PLUGIN_CATALOG) {
      expect(entry.manifest.display, entry.id).toBeDefined();
      expect(entry.manifest.display!.scope, entry.id).toBe(entry.loaders.includes("host") ? "global" : "session");
    }
    expect(new Set(PLUGIN_PACKAGES_OUTSIDE_DEFAULT.map(item => item.package)).size).toBe(PLUGIN_PACKAGES_OUTSIDE_DEFAULT.length);
  });

  it("only browser, computer use, english learning and the external subagents are off by default and can be disabled", () => {
    const optional = PLUGIN_CATALOG.filter(entry => entry.manifest.display!.canDisable).map(entry => entry.id);
    expect(optional).toEqual(["english-learning", "browser-tools", "computer-use", "subagent-codex", "subagent-claude-code"]);
    for (const id of optional) expect(pluginCatalogEntry(id)!.manifest.display!.defaultEnabled).toBe(false);
    // A Host without plugin switches keeps the Harness ones off.
    expect(harnessEntriesOffByDefault()).toEqual(["browser-tools", "computer-use", "subagent-codex", "subagent-claude-code"]);
  });

  it("names the tools a hand never gets: subagent and plugin-manager tools and `present`", () => {
    const names = handExcludedToolNames();
    expect(names).toContain("present");
    expect(names).toContain("remote_hand");
    expect(pluginCatalogEntry("remote-hand")?.dynamicTools).toBeUndefined();
    for (const tool of ["agent", "agent_fork", "send_message", "list_subagent_models", "harness_inspect", "plugin_edit_start"]) expect(names, tool).toContain(tool);
    for (const tool of ["read_file", "bash", "write_file", "web", "web_search", "task_list"]) expect(names, tool).not.toContain(tool);
  });

  it("builds the seed's off list from the off-by-default entries plus its own, and lets the server switch entries", () => {
    const off = seedDisabledPlugins();
    for (const id of [...SEED_DISABLED_HARNESS_ENTRIES, ...harnessEntriesOffByDefault()]) expect(off).toContain(id);
    expect(off).not.toContain("compaction-runtime");
    expect(seedDisabledPlugins({ enable: ["todo-tools"] })).not.toContain("todo-tools");
    expect(seedDisabledPlugins({ disable: ["document", "web-tools"] })).toContain("web-tools");
    for (const id of SEED_DISABLED_HOST_ENTRIES) expect(PLUGIN_CATALOG.find(entry => entry.id === id)?.loaders, id).toContain("host");
    for (const id of SEED_DISABLED_HARNESS_ENTRIES) expect(PLUGIN_CATALOG.find(entry => entry.id === id)?.loaders, id).toContain("harness");
  });

  it("trims the main Agent form by the disabled entries and keeps optional tools optional", () => {
    const trimmed = agentFormFor(seedDisabledPlugins());
    const ids = trimmed.members.map(member => member.id);
    expect(ids.length).toBeLessThan(MAIN_AGENT_FORM.members.length);
    const kept = new Set(trimmed.members.flatMap(member => member.toolNames));
    expect(kept.has("read_file")).toBe(true);
    const todoTools = pluginCatalogEntry("todo-tools")!.manifest.contributions.tools ?? [];
    expect(todoTools.length).toBeGreaterThan(0);
    for (const tool of todoTools) expect(kept.has(tool), tool).toBe(false);
    expect(trimmed.members.find(member => member.toolNames.includes("web_search"))?.optionalToolNames).toEqual(["web_search"]);
    expect(agentFormFor([]).members).toHaveLength(MAIN_AGENT_FORM.members.length);
  });
  it("space-tools owns all Space tool names and space-remote only publishes visitor executors", () => {
    const member = MAIN_AGENT_FORM.members.find(item => item.id === pluginCatalogEntry("space-tools")!.manifest.pluginId)!;
    const spaceOnly = member.toolNames.filter(name => name !== "session_history");
    expect(member.toolNames).toContain("session_history");
    expect(spaceOnly.length).toBeGreaterThan(0);
    expect(member.optionalToolNames ?? []).toEqual([]);
    expect(spaceOnly).toContain("send_file");
    const visitors = pluginCatalogEntry("space-remote")!.manifest.contributions;
    expect(visitors.tools).toEqual([]);
    expect(visitors.services).toContain("tools.space.visitors");
  });
});
