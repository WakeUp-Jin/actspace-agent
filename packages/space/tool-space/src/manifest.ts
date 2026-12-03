import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const TOOL_SPACE_PLUGIN_ID = "actspace.space-tools" as const;

export const manifest = defineBuiltinPluginManifest({
  display: {
    title: "Space 工具",
    description: "Space 里 Agent 用的消息、看板和订阅工具",
    scope: "session",
    defaultEnabled: true,
    canDisable: false,
  },
  pluginId: TOOL_SPACE_PLUGIN_ID,
  version: "0.1.0",
  name: "ActSpace Space Tools",
  entry: { entryId: "space-tools", behavior: "./plugin.js" },
  host: { required: [], optional: [] },
  frontend: null,
  injects: [
    "context.texts",
    "tools.runtime",
    "session.runtime",
    "space.roster",
    "space.service",
    "space.board",
    "context.assembly",
  ],
  contributions: {
    services: ["tools.space", "context.source.space"],
    tools: [
      "message_agents",
      "add_member",
      "suggest_keep",
      "board_read",
      "board_update",
      "assign_task",
      "reply_external",
      "propose_subscription",
      "session_history",
    ],
    prompts: [],
    events: [],
  },
});
