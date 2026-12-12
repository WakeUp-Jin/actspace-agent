import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const manifest = defineBuiltinPluginManifest({
  display: { title: "手服务", description: "按连接权限把本机工具借给其他服务", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.hand-service", version: "0.1.0", name: "手服务",
  entry: { entryId: "hand-service", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["session.runtime", "agent.runtime"],
  contributions: { services: ["hand.service"], prompts: [], tools: [], events: [] },
});
