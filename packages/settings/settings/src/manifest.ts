import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const manifest = defineBuiltinPluginManifest({
  pluginId: "actspace.settings", version: "0.1.0", name: "ActSpace Settings",
  display: { title: "服务设置", description: "管理连接、密钥和服务偏好", scope: "global", defaultEnabled: true, canDisable: false },
  entry: { entryId: "settings", behavior: "./plugin.js" },
  host: { required: [], optional: [] }, frontend: null, injects: [],
  contributions: { services: ["settings.service"], tools: [], prompts: [], events: [] },
});
