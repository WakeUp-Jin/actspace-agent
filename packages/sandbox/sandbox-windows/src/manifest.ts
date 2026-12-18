import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const SANDBOX_WINDOWS_PLUGIN_ID = "actspace.sandbox-windows" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Windows 沙箱", description: "在支持进程隔离的 Windows 主机上运行命令", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: SANDBOX_WINDOWS_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Windows Sandbox Backend",
  entry: { entryId: "sandbox-windows", behavior: "./plugin.js" },
  host: { required: ["process"], optional: [] },
  frontend: null,
  injects: ["sandbox", "actspace.host.sandbox"],
  contributions: { services: [], tools: [], prompts: [], events: [] },
});
