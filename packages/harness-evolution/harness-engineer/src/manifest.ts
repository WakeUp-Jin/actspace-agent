import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
import { HARNESS_ENGINEER_PROMPT_PLUGIN_ID as PROMPT_PLUGIN_ID } from "./engineer-prompt.js";

export const HARNESS_ENGINEER_PLUGIN_ID = "actspace.harness-engineer" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Harness 自进化", description: "调度 Harness 工程师，提供自进化页用的服务", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: HARNESS_ENGINEER_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Harness Engineer",
  entry: { entryId: "harness-engineer", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["context.texts", "actspace.host.session", "session.runtime", "agent.runtime"],
  contributions: { services: ["harness.evolution", "harness.input-sources"], tools: [], prompts: [], events: [] },
});

/** Harness 工程师的提示词：只在带标记的会话里注册，和调度插件分开，方便单独改。 */
export const promptManifest = defineBuiltinPluginManifest({
  display: { title: "工程师提示词", description: "只给 Harness 工程师的会话加系统提示词", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: PROMPT_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Harness Engineer Prompt",
  entry: { entryId: "harness-engineer-prompt", behavior: "./prompt-plugin.js", required: false },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["context.texts", "session.runtime", "actspace.host.prompt"],
  contributions: { services: ["harness-engineer-prompt"], tools: [], prompts: ["harness-engineer/v1"], events: [] },
});
