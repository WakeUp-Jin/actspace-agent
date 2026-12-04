import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const IM_SCHEDULE_PLUGIN_ID = "actspace.im-schedule" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "定时来源", description: "按时间点或 cron 表达式产生事件，订阅用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: IM_SCHEDULE_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Schedule Source",
  entry: { entryId: "im-schedule", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["im.subscription"],
  contributions: { services: ["im.schedule"], tools: [], prompts: [], events: [] },
});
