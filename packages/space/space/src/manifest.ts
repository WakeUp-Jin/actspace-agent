import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const SPACE_PLUGIN_ID = "actspace.space" as const;

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "Space",
    description: "多个 Agent 协作的空间：成员、消息投递、归档和删除",
    scope: "global",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: SPACE_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Space",
  entry: { entryId: "space", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["space.roster", "space.board", "actspace.host.session", "session.runtime", "context.texts"],
  contributions: { services: ["space.service"], tools: [], prompts: [], events: [] },
});
