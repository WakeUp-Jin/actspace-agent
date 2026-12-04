import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const IM_EMAIL_PLUGIN_ID = "actspace.im-email" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "邮件来源", description: "通过 IMAP 收邮件、SMTP 回信，订阅用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: IM_EMAIL_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Email Source",
  entry: { entryId: "im-email", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["im.subscription"],
  contributions: { services: ["im.email"], tools: [], prompts: [], events: [] },
});
