import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const PWSH_TOOLS_PLUGIN_ID = "actspace.pwsh-tools" as const;
export const PWSH_TOOLS_TOOLS = Object.freeze(["pwsh"] as const);
export const manifest = defineBuiltinPluginManifest({
  display: { title: "PowerShell", description: "在 Windows 上运行 PowerShell 命令", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: PWSH_TOOLS_PLUGIN_ID, version: "2.0.0", name: "ActSpace PowerShell Tools",
  entry: { entryId: "tools.pwsh-tools", behavior: "./plugin.js" },
  host: { required: ["process"], optional: [] }, frontend: null,
  injects: ["tools.runtime", "actspace.host.background-tasks", "actspace.host.session"],
  optionalInjects: ["sandbox", "actspace.host.process"],
  contributions: { services: ["tools.pwsh-tools"], tools: PWSH_TOOLS_TOOLS, prompts: [], events: [] },
});
