import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
import { REPORT_TO_USER_ENABLED } from "./gate.js";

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
      "update_member",
      ...(REPORT_TO_USER_ENABLED ? ["report_to_user"] : []),
      "suggest_keep",
      "board_read",
      "board_update",
      "board_plan",
      "assign_task",
      "reply_external",
      "propose_subscription",
      "send_file",
      "session_history",
    ],
    prompts: [],
    events: [],
  },
});

export const entranceManifest = defineBuiltinPluginManifest({
  pluginId: "actspace.space-entrance", version: "0.1.0", name: "ActSpace Space Entrance",
  display: { title: "Space 命令", description: "通过本机入口操作 Space", scope: "global", defaultEnabled: true, canDisable: false },
  entry: { entryId: "space-entrance", behavior: "./entrance-plugin.js" },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["local.entrance", "space.service", "space.board", "context.texts"],
  contributions: { services: [], tools: [], prompts: [], events: [] },
});
