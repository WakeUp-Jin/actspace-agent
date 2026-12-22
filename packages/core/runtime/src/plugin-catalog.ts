import type { Patch } from "@actspace/bundle";
import type { PluginManifest } from "@actspace/cordis-adapter";
import { manifest as approvalManifest } from "@actspace/approval/manifest";
import { manifest as autoReviewManifest } from "@actspace/auto-review/manifest";
import { manifest as backgroundTasksToolManifest } from "@actspace/tool-background-tasks/manifest";
import { manifest as browserToolsManifest } from "@actspace/tool-browser/manifest";
import { manifest as computerUseManifest } from "@actspace/tool-computer-use/manifest";
import { manifest as compactionManifest } from "@actspace/context-compaction/manifest";
import { manifest as contextBackgroundTasksManifest } from "@actspace/context-background-tasks/manifest";
import { manifest as contextAssemblyManifest } from "@actspace/context-assembly/manifest";
import { manifest as contextConversationManifest } from "@actspace/context-conversation/manifest";
import { manifest as contextDisclosureManifest } from "@actspace/context-disclosure/manifest";
import { manifest as contextEngineManifest } from "@actspace/context-engine/manifest";
import { manifest as contextRulesManifest } from "@actspace/context-rules/manifest";
import { manifest as contextRuntimeManifest } from "@actspace/context-runtime/manifest";
import { manifest as contextSkillsManifest } from "@actspace/context-skills/manifest";
import { manifest as contextSystemManifest } from "@actspace/context-system/manifest";
import { manifest as contextToolsManifest } from "@actspace/context-tools/manifest";
import { manifest as promptManifest } from "@actspace/prompt/manifest";
import { manifest as coreAgentManifest } from "@actspace/agent/manifest";
import { manifest as toolRuntimeManifest } from "@actspace/tool-runtime/manifest";
import { manifest as handServiceManifest } from "@actspace/hand-service/manifest";
import { manifest as englishLearningManifest } from "@actspace/english-learning/manifest";
import { manifest as fsReadManifest } from "@actspace/tool-fs-read/manifest";
import { manifest as fsSearchManifest } from "@actspace/tool-fs-search/manifest";
import { manifest as fsWriteManifest } from "@actspace/tool-fs-write/manifest";
import { manifest as pluginManagerManifest } from "@actspace/plugin-manager/manifest";
import { manifest as harnessEngineerManifest, promptManifest as harnessEngineerPromptManifest } from "@actspace/harness-engineer/manifest";
import { manifest as harnessEvaluationManifest } from "@actspace/harness-evaluation/manifest";
import { manifest as statsReadModelManifest, toolManifest as statsQueryManifest } from "@actspace/stats-read-model/manifest";
import { manifest as workspaceManifest } from "@actspace/workspace/manifest";
import { manifest as connectionsManifest } from "@actspace/connections/manifest";
import { manifest as settingsManifest } from "@actspace/settings/manifest";
import { manifest as agentHostManifest } from "@actspace/agent-host/manifest";
import { manifest as headlessManifest } from "@actspace/headless/manifest";
import { manifest as imageGenerationManifest } from "@actspace/tool-image-generation/manifest";
import { manifest as imageInspectionManifest } from "@actspace/tool-image-inspection/manifest";
import { manifest as deepSearchManifest } from "@actspace/tool-deep-search/manifest";
import { manifest as remoteHandManifest } from "@actspace/tool-remote-hand/manifest";
import { manifest as documentManifest } from "@actspace/tool-document/manifest";
import { manifest as llmServiceManifest } from "@actspace/llm-service/manifest";
import { manifest as sandboxManifest } from "@actspace/sandbox/manifest";
import { manifest as sandboxNonoManifest } from "@actspace/sandbox-nono/manifest";
import { manifest as sandboxSeatbeltManifest } from "@actspace/sandbox-seatbelt/manifest";
import { manifest as sandboxWindowsManifest } from "@actspace/sandbox-windows/manifest";
import { manifest as sandboxAppContainerManifest } from "@actspace/sandbox-appcontainer/manifest";
import { manifest as checkpointPolicyManifest } from "@actspace/session-checkpoint-policy/manifest";
import { manifest as sessionJournalManifest } from "@actspace/session-journal/manifest";
import { manifest as sessionPersistenceManifest } from "@actspace/session-persistence/manifest";
import { manifest as sessionJsonlManifest } from "@actspace/session-persistence-jsonl/manifest";
import { manifest as sessionProjectionManifest } from "@actspace/session-projection/manifest";
import { manifest as shellManifest } from "@actspace/tool-shell/manifest";
import { manifest as pwshManifest } from "@actspace/tool-pwsh/manifest";
import { manifest as sideChatManifest } from "@actspace/side-chat/manifest";
import { manifest as sessionTranscriptManifest } from "@actspace/session-transcript/manifest";
import { manifest as subagentToolsManifest } from "@actspace/tool-subagent/manifest";
import { manifest as subagentCodexManifest } from "@actspace/subagent-codex/manifest";
import { manifest as subagentClaudeCodeManifest } from "@actspace/subagent-claude-code/manifest";
import { manifest as todoToolsManifest, projectionManifest as todoProjectionManifest } from "@actspace/tool-todo/manifest";
import { manifest as webManifest } from "@actspace/tool-web/manifest";
import { manifest as contextTextsManifest } from "@actspace/context-texts/manifest";
import { manifest as contextFilesManifest } from "@actspace/context-files/manifest";
import { manifest as rosterManifest } from "@actspace/roster/manifest";
import { manifest as spaceBoardManifest } from "@actspace/space-board/manifest";
import { manifest as spaceManifest } from "@actspace/space/manifest";
import { manifest as localEntranceManifest } from "@actspace/local-entrance/manifest";
import { entranceManifest as spaceEntranceManifest } from "@actspace/tool-space/manifest";
import { manifest as spaceToolsManifest } from "@actspace/tool-space/manifest";
import { manifest as spaceRemoteManifest } from "@actspace/tool-space-remote/manifest";
import { manifest as subscriptionManifest } from "@actspace/subscription/manifest";
import { manifest as imFeishuManifest } from "@actspace/im-feishu/manifest";
import { manifest as imScheduleManifest } from "@actspace/im-schedule/manifest";
import { manifest as imGithubManifest } from "@actspace/im-github/manifest";
import { manifest as imEmailManifest } from "@actspace/im-email/manifest";
import { manifest as imWebhookManifest } from "@actspace/im-webhook/manifest";
import { agentFactoryManifest, agentRuntimeManifest, runtimeManifest, sessionRuntimeManifest } from "./manifests.js";

/** Where a plugin is loaded: the Host's Cordis loader (`cordis.yml`), a session's Harness, or both. */
export type PluginLoader = "host" | "harness";

export type PluginCatalogEntry = {
  /** Entry id; unchanged from the loader and Harness tables, persisted in logs and Harness records. */
  readonly id: string;
  readonly manifest: PluginManifest;
  /** Load entry (package subpath) resolved by the Host loader and the default-Harness bundler. */
  readonly module: string;
  readonly loaders: readonly PluginLoader[];
  /**
   * How many instances run: `global` is one on the Host, `per-harness` is one in every Harness (and, when `loaders` also has
   * `host`, a Host row for Host code on top of them, like `context-texts`). Absent: `global` for a Host-only row,
   * `per-harness` for a Harness-only row, and `global` for `llm-service`, the one row listed once whichever way it loads.
   */
  readonly instances?: "global" | "per-harness";
  /** Codec subpath for plugins that own session event codecs. */
  readonly codec?: string;
  /** Capability directory under `packages/`; shown on the plugin page. */
  readonly directory: string;
  /** The Host composition admits this manifest (host capability checks, codecs, plugin list). */
  readonly admitOnHost?: boolean;
  /**
   * Tools this entry does not hand to a desktop that connects to this server as a hand (设计：agent-core-seed-and-hand.md 7.1):
   * `true` for every tool of the entry, or the listed names. Absent: all its tools are handed out.
   */
  readonly handExcluded?: true | readonly string[];
  /**
   * Manifest tools the Host may leave unregistered because it has no port for them (`web_search` without a search key).
   * The main Agent form does not count them as missing.
   */
  readonly optionalTools?: readonly string[];
  /** The entry registers tools at run time (e.g. Space member tools): the main Agent form lets all of them through. */
  readonly dynamicTools?: true;
};

const host = ["host"] as const;
const harness = ["harness"] as const;

/**
 * The single place where a plugin is registered. Order is load order: Host rows follow the previous
 * `cordis.yml` order, Harness rows the previous default-Harness order (`llm-service` is both).
 * `cordis.yml`, the Host loader table, the default-Harness rows and the Harness bundle inputs are
 * all derived from this list.
 */
export const PLUGIN_CATALOG: readonly PluginCatalogEntry[] = Object.freeze([
  { id: "actspace-runtime", manifest: runtimeManifest, module: "@actspace/runtime/cordis", loaders: host, directory: "core" },
  { id: "settings", manifest: settingsManifest, module: "@actspace/settings/plugin", loaders: host, directory: "settings" },
  { id: "connections", manifest: connectionsManifest, module: "@actspace/connections/plugin", loaders: host, directory: "connections" },
  { id: "workspace", manifest: workspaceManifest, module: "@actspace/workspace/plugin", loaders: host, directory: "workspace" },
  { id: "session-journal", manifest: sessionJournalManifest, module: "@actspace/session-journal/plugin", loaders: host, codec: "@actspace/session-journal/codec", directory: "session" },
  { id: "session-persistence", manifest: sessionPersistenceManifest, module: "@actspace/session-persistence/plugin", loaders: host, directory: "session" },
  { id: "session-jsonl", manifest: sessionJsonlManifest, module: "@actspace/session-persistence-jsonl/plugin", loaders: host, directory: "session" },
  { id: "session-projection", manifest: sessionProjectionManifest, module: "@actspace/session-projection/plugin", loaders: host, directory: "session" },
  { id: "session-runtime", manifest: sessionRuntimeManifest, module: "@actspace/runtime/session", loaders: host, directory: "core" },
  { id: "session-checkpoint-policy", manifest: checkpointPolicyManifest, module: "@actspace/session-checkpoint-policy/plugin", loaders: harness, directory: "session" },
  { id: "llm-service", manifest: llmServiceManifest, module: "@actspace/llm-service/plugin", loaders: ["host", "harness"], directory: "llm" },
  { id: "todo-projection", manifest: todoProjectionManifest, module: "@actspace/tool-todo/projection", loaders: harness, directory: "todo" },
  { id: "core-agent", manifest: coreAgentManifest, module: "@actspace/agent/plugin", loaders: host, directory: "core" },
  { id: "context-texts", manifest: contextTextsManifest, module: "@actspace/context-texts/plugin", loaders: ["host", "harness"], instances: "per-harness", directory: "context" },
  { id: "local-entrance", manifest: localEntranceManifest, module: "@actspace/local-entrance/plugin", loaders: host, directory: "local-entrance" },
  { id: "roster", manifest: rosterManifest, module: "@actspace/roster/plugin", loaders: host, directory: "space" },
  { id: "space-board", manifest: spaceBoardManifest, module: "@actspace/space-board/plugin", loaders: host, directory: "space" },
  { id: "space", manifest: spaceManifest, module: "@actspace/space/plugin", loaders: host, directory: "space" },
  { id: "space-entrance", manifest: spaceEntranceManifest, module: "@actspace/tool-space/entrance-plugin", loaders: host, directory: "space" },
  { id: "agent-runtime", manifest: agentRuntimeManifest, module: "@actspace/runtime/agent-runtime", loaders: host, directory: "core" },
  { id: "hand-service", manifest: handServiceManifest, module: "@actspace/hand-service/plugin", loaders: host, directory: "hand" },
  { id: "headless-runner", manifest: headlessManifest, module: "@actspace/headless/plugin", loaders: host, directory: "host" },
  { id: "agent-host", manifest: agentHostManifest, module: "@actspace/agent-host/plugin", loaders: host, directory: "host" },
  { id: "english-learning", manifest: englishLearningManifest, module: "@actspace/english-learning/plugin", loaders: host, directory: "english-learning" },
  { id: "side-chat", manifest: sideChatManifest, module: "@actspace/side-chat/plugin", loaders: harness, directory: "side-chat" },
  { id: "session-transcript", manifest: sessionTranscriptManifest, module: "@actspace/session-transcript/plugin", loaders: host, directory: "session" },
  { id: "stats-read-model", manifest: statsReadModelManifest, module: "@actspace/stats-read-model/plugin", loaders: host, directory: "stats" },
  { id: "harness-evaluation", manifest: harnessEvaluationManifest, module: "@actspace/harness-evaluation/plugin", loaders: host, directory: "harness-evolution" },
  { id: "harness-engineer", manifest: harnessEngineerManifest, module: "@actspace/harness-engineer/plugin", loaders: host, directory: "harness-evolution" },
  { id: "harness-engineer-prompt", manifest: harnessEngineerPromptManifest, module: "@actspace/harness-engineer/prompt-plugin", loaders: harness, directory: "harness-evolution" },
  { id: "subscription", manifest: subscriptionManifest, module: "@actspace/subscription/plugin", loaders: host, directory: "im" },
  { id: "im-feishu", manifest: imFeishuManifest, module: "@actspace/im-feishu/plugin", loaders: host, directory: "im" },
  { id: "im-schedule", manifest: imScheduleManifest, module: "@actspace/im-schedule/plugin", loaders: host, directory: "im" },
  { id: "im-github", manifest: imGithubManifest, module: "@actspace/im-github/plugin", loaders: host, directory: "im" },
  { id: "im-email", manifest: imEmailManifest, module: "@actspace/im-email/plugin", loaders: host, directory: "im" },
  { id: "im-webhook", manifest: imWebhookManifest, module: "@actspace/im-webhook/plugin", loaders: host, directory: "im" },

  { id: "auto-review", manifest: autoReviewManifest, module: "@actspace/auto-review/plugin", loaders: harness, directory: "approval" },
  { id: "tools-approval", manifest: approvalManifest, module: "@actspace/approval/plugin", loaders: harness, directory: "approval" },
  { id: "sandbox", manifest: sandboxManifest, module: "@actspace/sandbox/plugin", loaders: harness, directory: "sandbox", admitOnHost: true },
  { id: "sandbox-nono", manifest: sandboxNonoManifest, module: "@actspace/sandbox-nono/plugin", loaders: harness, directory: "sandbox", admitOnHost: true },
  { id: "sandbox-seatbelt", manifest: sandboxSeatbeltManifest, module: "@actspace/sandbox-seatbelt/plugin", loaders: harness, directory: "sandbox", admitOnHost: true },
  { id: "sandbox-windows", manifest: sandboxWindowsManifest, module: "@actspace/sandbox-windows/plugin", loaders: harness, directory: "sandbox", admitOnHost: true },
  { id: "sandbox-appcontainer", manifest: sandboxAppContainerManifest, module: "@actspace/sandbox-appcontainer/plugin", loaders: harness, directory: "sandbox", admitOnHost: true },
  { id: "tools-runtime", manifest: toolRuntimeManifest, module: "@actspace/tool-runtime/plugin", loaders: harness, directory: "core" },
  { id: "context-files", manifest: contextFilesManifest, module: "@actspace/context-files/plugin", loaders: harness, directory: "context" },
  { id: "context-engine", manifest: contextEngineManifest, module: "@actspace/context-engine/plugin", loaders: harness, codec: "@actspace/context-engine/codec", directory: "context" },
  { id: "prompt-runtime", manifest: promptManifest, module: "@actspace/prompt/plugin", loaders: harness, directory: "context" },
  { id: "context-assembly", manifest: contextAssemblyManifest, module: "@actspace/context-assembly/plugin", loaders: harness, directory: "context" },
  { id: "context-system", manifest: contextSystemManifest, module: "@actspace/context-system/plugin", loaders: harness, directory: "context" },
  { id: "context-rules", manifest: contextRulesManifest, module: "@actspace/context-rules/plugin", loaders: harness, directory: "context" },
  { id: "context-skills", manifest: contextSkillsManifest, module: "@actspace/context-skills/plugin", loaders: harness, directory: "context" },
  { id: "context-runtime", manifest: contextRuntimeManifest, module: "@actspace/context-runtime/plugin", loaders: harness, directory: "context" },
  { id: "context-conversation", manifest: contextConversationManifest, module: "@actspace/context-conversation/plugin", loaders: harness, directory: "context" },
  { id: "context-tools", manifest: contextToolsManifest, module: "@actspace/context-tools/plugin", loaders: harness, directory: "context" },
  { id: "context-background-tasks", manifest: contextBackgroundTasksManifest, module: "@actspace/context-background-tasks/plugin", loaders: harness, directory: "context" },
  { id: "context-disclosure", manifest: contextDisclosureManifest, module: "@actspace/context-disclosure/plugin", loaders: harness, directory: "context" },
  { id: "compaction-runtime", manifest: compactionManifest, module: "@actspace/context-compaction/plugin", loaders: harness, directory: "context" },
  { id: "filesystem-read", manifest: fsReadManifest, module: "@actspace/tool-fs-read/plugin", loaders: harness, directory: "fs", admitOnHost: true, handExcluded: ["present"] },
  { id: "filesystem-search", manifest: fsSearchManifest, module: "@actspace/tool-fs-search/plugin", loaders: harness, directory: "fs", admitOnHost: true },
  { id: "filesystem-write", manifest: fsWriteManifest, module: "@actspace/tool-fs-write/plugin", loaders: harness, directory: "fs", admitOnHost: true },
  { id: "web-tools", manifest: webManifest, module: "@actspace/tool-web/plugin", loaders: harness, directory: "web", admitOnHost: true, optionalTools: ["web_search"] },
  { id: "deep-search", manifest: deepSearchManifest, module: "@actspace/tool-deep-search/plugin", loaders: harness, directory: "web", admitOnHost: true },
  { id: "remote-hand", manifest: remoteHandManifest, module: "@actspace/tool-remote-hand/plugin", loaders: harness, directory: "hand", handExcluded: true, admitOnHost: true },
  { id: "image-generation", manifest: imageGenerationManifest, module: "@actspace/tool-image-generation/plugin", loaders: harness, directory: "image", admitOnHost: true },
  { id: "shell-tools", manifest: shellManifest, module: "@actspace/tool-shell/plugin", loaders: harness, directory: "shell", admitOnHost: true },
  { id: "pwsh-tools", manifest: pwshManifest, module: "@actspace/tool-pwsh/plugin", loaders: harness, directory: "shell", admitOnHost: true },
  { id: "image-inspection", manifest: imageInspectionManifest, module: "@actspace/tool-image-inspection/plugin", loaders: harness, directory: "image", admitOnHost: true },
  { id: "document", manifest: documentManifest, module: "@actspace/tool-document/plugin", loaders: harness, directory: "document", admitOnHost: true },
  { id: "todo-tools", manifest: todoToolsManifest, module: "@actspace/tool-todo/plugin", loaders: harness, codec: "@actspace/tool-todo/codec", directory: "todo", admitOnHost: true },
  { id: "browser-tools", manifest: browserToolsManifest, module: "@actspace/tool-browser/plugin", loaders: harness, directory: "browser" },
  { id: "computer-use", manifest: computerUseManifest, module: "@actspace/tool-computer-use/plugin", loaders: harness, directory: "computer-use", handExcluded: true },
  { id: "background-tasks", manifest: backgroundTasksToolManifest, module: "@actspace/tool-background-tasks/plugin", loaders: harness, directory: "background-tasks" },
  { id: "subagent-tools", manifest: subagentToolsManifest, module: "@actspace/tool-subagent/plugin", loaders: harness, directory: "subagent", handExcluded: true },
  { id: "subagent-codex", manifest: subagentCodexManifest, module: "@actspace/subagent-codex/plugin", loaders: harness, directory: "subagent" },
  { id: "subagent-claude-code", manifest: subagentClaudeCodeManifest, module: "@actspace/subagent-claude-code/plugin", loaders: harness, directory: "subagent" },
  { id: "stats-query", manifest: statsQueryManifest, module: "@actspace/stats-read-model/tools", loaders: harness, directory: "stats", handExcluded: true },
  { id: "plugin-manager", manifest: pluginManagerManifest, module: "@actspace/plugin-manager/plugin", loaders: harness, directory: "harness-evolution", handExcluded: true },
  // 工具名只由 space-tools 登记，会话归属决定可见性和使用本地或来访执行器。
  { id: "space-tools", manifest: spaceToolsManifest, module: "@actspace/tool-space/plugin", loaders: harness, directory: "space", handExcluded: true },
  // 来访执行器独立打包。没有反向端口时仍提供空表和空上下文源。
  { id: "space-remote", manifest: spaceRemoteManifest, module: "@actspace/tool-space-remote/plugin", loaders: harness, directory: "server-agent", handExcluded: true, dynamicTools: true },
  { id: "agent-factory", manifest: agentFactoryManifest, module: "@actspace/runtime/agent-factory", loaders: harness, directory: "core" },
]);

/** Packages that ship a `plugin.ts` but are intentionally not part of the default composition. */
export const PLUGIN_PACKAGES_OUTSIDE_DEFAULT: readonly { readonly package: string; readonly reason: string }[] = Object.freeze([
  { package: "@actspace/agent-loop", reason: "只在 CLI 装配（apps/cli/cordis.yml）里加载" },
  { package: "@actspace/agent-service", reason: "Codec 由基础 Bundle 准入，行为由应用直接调用" },
  { package: "@actspace/harness-control", reason: "Agent 运行时当库用，直接调用" },
  { package: "@actspace/host-methods", reason: "全局插件登记 Host 协议方法的类型和辅助函数" },
  { package: "@actspace/scope", reason: "只提供作用域类，由 Agent 注册表等包直接引用" },
  { package: "@actspace/subagent", reason: "子智能体管理器与工具定义，由运行时创建、tool-subagent 注册" },
  { package: "@actspace/llm-pi-ai", reason: "模型适配库，由桌面端和远程 Host 直接构造适配器，运行时只重新导出" },
]);

const byId = new Map(PLUGIN_CATALOG.map(entry => [entry.id, entry]));

/** `per-harness` when every Harness carries its own copy of the entry, `global` when there is one. */
export function pluginInstances(entry: Pick<PluginCatalogEntry, "loaders" | "instances">): "global" | "per-harness" {
  return entry.instances ?? (entry.loaders.includes("host") ? "global" : "per-harness");
}

export function pluginCatalogEntry(id: string): PluginCatalogEntry | undefined {
  return byId.get(id);
}

/**
 * A Harness entry that contributes tools (statically in its manifest, or at run time: `dynamicTools`). Each one is published as its own artifact under its manifest's
 * plugin id (so a patch can replace that one plugin) and is a member of the main Agent form; the other
 * Harness entries (loop, context, tools runtime, sandbox, approval) form the shared kernel closure.
 */
export function isHarnessToolPlugin(entry: PluginCatalogEntry | undefined): entry is PluginCatalogEntry {
  return entry !== undefined && entry.loaders.includes("harness") && ((entry.manifest.contributions.tools?.length ?? 0) > 0 || entry.dynamicTools === true);
}

export function harnessToolPluginEntries(): readonly PluginCatalogEntry[] {
  return PLUGIN_CATALOG.filter(isHarnessToolPlugin);
}

/**
 * Harness entries a user turns on in 扩展 › 插件 (`canDisable`, `defaultEnabled: false`). A Host without
 * plugin switches (CLI, remote Host) leaves them off, e.g. the external subagents that run local CLIs.
 */
export function harnessEntriesOffByDefault(): readonly string[] {
  return PLUGIN_CATALOG
    .filter(entry => entry.loaders.includes("harness") && entry.manifest.display?.canDisable === true && entry.manifest.display.defaultEnabled === false)
    .map(entry => entry.id);
}

/** Tool names that are not handed to a connected desktop (`handExcluded` rows). */
export function handExcludedToolNames(catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): readonly string[] {
  return catalog.flatMap(entry => entry.handExcluded === true ? entry.manifest.contributions.tools ?? [] : entry.handExcluded ?? []);
}

/**
 * The seed (设计：agent-core-seed-and-hand.md 第 5 节): the entries a freshly installed server does not load. Harness entries
 * are switched off through `disabledPlugins` only (a composition patch would drop `todo-tools`' event codecs and old sessions
 * with todo records would not read). Passing `disabledPlugins` replaces the off-by-default list, so the seed carries those too.
 */
export const SEED_DISABLED_HARNESS_ENTRIES: readonly string[] = Object.freeze([
  "todo-tools", "deep-search", "image-generation", "image-inspection", "document", "browser-tools", "computer-use", "subagent-codex", "subagent-claude-code", "sandbox-seatbelt", "stats-query",
  // 行为类的行已经搬进 harness（每套 harness 一份）；它们在 CLI Host 上无事可做，种子照旧不装。
  "todo-projection", "side-chat", "harness-engineer-prompt",
]);
/** Host rows the seed leaves out (`disabledHostEntries`): on a CLI Host they sleep or have no effect, so switching them off only loads less. */
export const SEED_DISABLED_HOST_ENTRIES: readonly string[] = Object.freeze(["english-learning", "headless-runner", "harness-evaluation", "harness-engineer"]);

/** `disabledPlugins` for the seed, with the entries the server's `plugins.enable` / `plugins.disable` add or remove. */
export function seedDisabledPlugins(overrides: { readonly enable?: readonly string[]; readonly disable?: readonly string[] } = {}): readonly string[] {
  const off = new Set([...SEED_DISABLED_HARNESS_ENTRIES, ...harnessEntriesOffByDefault(), ...overrides.disable ?? []]);
  for (const id of overrides.enable ?? []) off.delete(id);
  return [...off];
}

/**
 * Optional Harness entries (manifest `required: false`) whose manifest requires a Host capability the Host
 * does not have; they are not loaded. Required entries are never dropped silently (for example approval):
 * a missing capability there must fail loudly instead.
 */
export function harnessEntriesMissingHostCapabilities(capabilityCeiling: readonly string[]): readonly string[] {
  return PLUGIN_CATALOG
    .filter(entry => entry.loaders.includes("harness") && entry.manifest.behaviors[0]?.required === false && entry.manifest.behaviors[0].host.required.some(capability => !capabilityCeiling.includes(capability)))
    .map(entry => entry.id);
}

/** A catalog row as this startup runs it: replaced by a bundle's copy, or switched off by a bundle or `harness.yml`. */
export type EffectiveCatalogEntry = PluginCatalogEntry & {
  /** The bundle (`<bundle>#n` operation id) and artifact that replaced this entry. */
  readonly replacedBy?: { readonly bundle: string; readonly artifactId: string; readonly manifestEntryId: string };
  /** The bundle (or `profile` for a `harness.yml` override) that switched this entry off. */
  readonly disabledBy?: string;
};

/**
 * The catalog with a launcher selection's patches applied, so the plugin page, the switches and the loader agree
 * on what this startup runs. Targets are catalog ids on both sides. Rows keep their built-in manifest (title, switch
 * settings); `replacedBy` says which artifact runs instead. A target that is not in the catalog is left out: the
 * composition check already refused it at submit time.
 */
export function effectiveCatalog(patches: readonly (Patch | undefined)[], catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): readonly EffectiveCatalogEntry[] {
  const replaced = new Map<string, NonNullable<EffectiveCatalogEntry["replacedBy"]>>();
  const disabled = new Map<string, string>();
  for (const patch of patches) for (const operation of patch?.operations ?? []) {
    const bundle = operation.id.split("#")[0] ?? operation.id;
    if (operation.kind === "replace") replaced.set(operation.target, { bundle, artifactId: operation.artifactId, manifestEntryId: operation.manifestEntryId });
    else if (operation.kind === "disable" || operation.kind === "remove") disabled.set(operation.target, bundle);
  }
  return catalog.map((entry) => {
    const replacedBy = replaced.get(entry.id);
    const disabledBy = disabled.get(entry.id);
    return replacedBy === undefined && disabledBy === undefined ? entry : Object.freeze({ ...entry, ...(replacedBy ? { replacedBy } : {}), ...(disabledBy ? { disabledBy } : {}) });
  });
}
