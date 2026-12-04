import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const IM_FEISHU_PLUGIN_ID = "actspace.im-feishu" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "飞书来源", description: "接收飞书群消息和机器人消息，订阅用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: IM_FEISHU_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Feishu Source",
  entry: { entryId: "im-feishu", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["im.subscription"],
  contributions: { services: ["im.feishu"], tools: [], prompts: [], events: [] },
});
