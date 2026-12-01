import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const HARNESS_ENGINEER_PLUGIN_ID = "actspace.harness-engineer" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Harness 自进化", description: "调度 Harness 工程师，提供自进化页用的服务", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: HARNESS_ENGINEER_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Harness Engineer",
  entry: { entryId: "harness-engineer", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] },
  frontend: null,
  injects: [],
  contributions: { services: ["harness.evolution"], tools: [], prompts: [], events: [] },
});
