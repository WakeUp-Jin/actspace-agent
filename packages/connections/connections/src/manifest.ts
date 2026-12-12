import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "服务连接",
    description: "配对、远端会话、Space 成员和手",
    scope: "global",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: "actspace.connections",
  name: "ActSpace connections",
  version: "0.1.0",
  entry: { entryId: "connections", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["actspace.host.methods", "actspace.host.connections"],
  contributions: {
    services: [
      "connections.service",
      "remote-runner.server-port",
      "space.server-port",
      "actspace.host.tools.remote-hand",
    ],
    tools: [],
    prompts: [],
    events: [],
  },
});
