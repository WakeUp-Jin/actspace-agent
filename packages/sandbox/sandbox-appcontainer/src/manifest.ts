import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const SANDBOX_APPCONTAINER_PLUGIN_ID = "actspace.sandbox-appcontainer" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "AppContainer", description: "在 Windows 上使用 AppContainer 隔离本地命令", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: SANDBOX_APPCONTAINER_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace AppContainer Backend",
  entry: { entryId: "sandbox-appcontainer", behavior: "./plugin.js" },
  host: { required: ["process"], optional: [] },
  frontend: null,
  injects: ["sandbox", "actspace.host.sandbox"],
  contributions: { services: [], tools: [], prompts: [], events: [] },
});
