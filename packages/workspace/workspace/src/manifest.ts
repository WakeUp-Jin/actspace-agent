import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "工作区和代码审查",
    description: "工作目录、文件、Git 分支与差异",
    scope: "global",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: "actspace.workspace",
  name: "ActSpace workspace",
  version: "0.1.0",
  entry: { entryId: "workspace", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["actspace.host.methods", "actspace.host.workspace"],
  contributions: { services: ["workspace.service", "actspace.host.tools.browser"], tools: [], prompts: [], events: [] },
});
