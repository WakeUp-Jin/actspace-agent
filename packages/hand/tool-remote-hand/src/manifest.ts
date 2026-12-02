import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";
export const REMOTE_HAND_PLUGIN_ID = "actspace.tool-remote-hand" as const;
export const REMOTE_HAND_HOST_PORT_ID = "actspace.host.tools.remote-hand" as const;
/**
 * The proxy tools are registered at run time (one per tool of every connected server), so the manifest lists none:
 * the main Agent form lets them through because the catalog row says `dynamicTools`.
 */
export const manifest = defineBuiltinPluginManifest({
  display: { title: "远端工具", description: "把已连接服务器上的工具当作本机工具使用", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: REMOTE_HAND_PLUGIN_ID, version: "1.0.0", name: "ActSpace Remote Hand",
  entry: { entryId: "tools.remote-hand", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["tools.runtime"],
  // Without the Host port (a Host that is not the desktop) nothing is registered.
  optionalInjects: [REMOTE_HAND_HOST_PORT_ID],
  contributions: { services: ["tools.remote-hand"], tools: [], prompts: [], events: [] },
});
