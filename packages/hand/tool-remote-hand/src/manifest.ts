import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const REMOTE_HAND_PLUGIN_ID = "actspace.tool-remote-hand" as const;
export const REMOTE_HAND_HOST_PORT_ID = "actspace.host.tools.remote-hand" as const;
export const REMOTE_HAND_TOOL = "remote_hand";
export const manifest = defineBuiltinPluginManifest({
  display: { title: "远端工具", description: "借用其他服务的工具", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: REMOTE_HAND_PLUGIN_ID, version: "1.0.0", name: "ActSpace Remote Hand",
  entry: { entryId: "tools.remote-hand", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["tools.runtime"],
  optionalInjects: [REMOTE_HAND_HOST_PORT_ID],
  contributions: { services: ["tools.remote-hand"], tools: [REMOTE_HAND_TOOL], prompts: [], events: [] },
});
