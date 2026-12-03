import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const manifest = defineBuiltinPluginManifest({
  display: { title: "侧边对话", description: "不打断主对话，在旁边提问", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.side-chat", version: "0.1.0", name: "侧边对话",
  entry: { entryId: "side-chat", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["context.texts", "session.runtime", "actspace.host.prompt"],
  contributions: { services: ["side-chat"], prompts: ["side-chat/v1"], tools: [], events: [] },
});
