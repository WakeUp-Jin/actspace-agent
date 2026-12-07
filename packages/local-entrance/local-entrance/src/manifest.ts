import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const LOCAL_ENTRANCE_PLUGIN_ID = "actspace.local-entrance";
export const manifest = defineBuiltinPluginManifest({
  pluginId: LOCAL_ENTRANCE_PLUGIN_ID, version: "0.1.0", name: "ActSpace Local Entrance",
  display: { title: "本机入口", description: "本机命令连接 ActSpace 的入口", scope: "global", defaultEnabled: true, canDisable: false },
  entry: { entryId: "local-entrance", behavior: "./plugin.js" },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["actspace.host.session", "context.texts"],
  contributions: { services: ["local.entrance"], tools: [], prompts: [], events: [] },
});
