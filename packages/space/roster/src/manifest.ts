import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const ROSTER_PLUGIN_ID = "actspace.roster" as const;

export const manifest = defineBuiltinPluginManifest({
  display: { title: "Agent 名册", description: "管理 Agent 的名字、头像、模型和归属，所有 Space 共用", scope: "global", defaultEnabled: true, canDisable: false },
  pluginId: ROSTER_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Roster",
  entry: { entryId: "roster", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: ["actspace.host.session", "session.runtime"],
  contributions: { services: ["space.roster"], tools: [], prompts: [], events: ["space/roster-changed"] },
});
