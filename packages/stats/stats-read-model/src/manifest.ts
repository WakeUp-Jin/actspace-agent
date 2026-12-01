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
  injects: ["actspace.host.session", "session.runtime"],
  contributions: { services: ["stats.read-model"], tools: [], prompts: [], events: [] },
});

/** 查询工具随 Harness 装载，读取模型本身只在 Host 装载一份。 */
export const toolManifest = defineBuiltinPluginManifest({
  display: { title: "Harness 指标查询", description: "让 Agent 查询与统计页一致的 Harness 指标", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.stats-query", version: "0.1.0", name: "Harness Stats Query",
  entry: { entryId: "stats-query", behavior: "./tools.js" },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["tools.runtime", "stats.read-model"],
  contributions: { services: [], tools: ["harness_stats"], prompts: [], events: [] },
});
