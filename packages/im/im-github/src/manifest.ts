import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const IM_GITHUB_PLUGIN_ID = "actspace.im-github" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "GitHub 来源", description: "接收 GitHub 仓库的 issue、PR 等事件，订阅用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: IM_GITHUB_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace GitHub Source",
  entry: { entryId: "im-github", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["im.subscription"],
  contributions: { services: ["im.github"], tools: [], prompts: [], events: [] },
});
