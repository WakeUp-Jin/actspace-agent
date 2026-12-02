import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const manifest = defineBuiltinPluginManifest({
  display: { title: "手服务", description: "把这台服务器的工具交给连上来的桌面端调用，不经过模型", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.hand-service", version: "0.1.0", name: "手服务",
  entry: { entryId: "hand-service", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["session.runtime", "agent.runtime"],
  contributions: { services: ["hand.service"], prompts: [], tools: [], events: [] },
});
