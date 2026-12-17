import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const HARNESS_EVALUATION_PLUGIN_ID = "actspace.harness-evaluation" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Harness 评估", description: "用 Harbor 对比当前版本和候选版本", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: HARNESS_EVALUATION_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Harness Evaluation",
  entry: { entryId: "harness-evaluation", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["context.texts", "llm.service", "actspace.host.session"],
  // 没有 Host 提供模型连接时，服务仍然加载，`evaluate` 返回 `not-evaluated`（`no-model`）。
  // 没有 Host 保存登录信息时，云端显示为没连接。
  optionalInjects: ["actspace.host.model-connection", "actspace.host.evaluation-credentials", "session.storage", "space.roster"],
  contributions: { services: ["harness.evaluation"], tools: [], prompts: [], events: [] },
});
