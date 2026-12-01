import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const STATS_READ_MODEL_PLUGIN_ID = "actspace.stats-read-model" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "统计读取", description: "用量、Harness 统计和上下文历史的可丢弃读取模型", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: STATS_READ_MODEL_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Stats Read Model",
  entry: { entryId: "stats-read-model", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] },
  frontend: null,
  injects: [],
  contributions: { services: ["stats.read-model"], tools: [], prompts: [], events: [] },
});
