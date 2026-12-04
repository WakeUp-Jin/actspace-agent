import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const SUBSCRIPTION_PLUGIN_ID = "actspace.subscription" as const;

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "外部订阅",
    description: "把飞书、邮件等外部来源的事件按订阅投进 Space，并管理来源账号",
    scope: "global",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: SUBSCRIPTION_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Subscription",
  entry: { entryId: "subscription", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["space.service", "actspace.host.subscription", "context.texts"],
  contributions: { services: ["im.subscription"], tools: [], prompts: [], events: [] },
});
