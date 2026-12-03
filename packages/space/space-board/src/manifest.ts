import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const SPACE_BOARD_PLUGIN_ID = "actspace.space-board" as const;

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "Space 看板",
    description: "每个 Space 的任务和通知看板",
    scope: "global",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: SPACE_BOARD_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Space Board",
  entry: { entryId: "space-board", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["actspace.host.session", "context.texts"],
  contributions: { services: ["space.board"], tools: [], prompts: [], events: [] },
});
