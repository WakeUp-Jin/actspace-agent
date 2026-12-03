import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const IM_WEBHOOK_PLUGIN_ID = "actspace.im-webhook" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Webhook 来源", description: "接收任意系统发来的 HTTP 回调，订阅用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: IM_WEBHOOK_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Webhook Source",
  entry: { entryId: "im-webhook", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["im.subscription"],
  contributions: { services: ["im.webhook"], tools: [], prompts: [], events: [] },
});
