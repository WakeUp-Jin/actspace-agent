import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const TOOL_SPACE_REMOTE_PLUGIN_ID = "actspace.tool-space-remote" as const;
/** Host 端口提供反向通道、文件快照和每轮 Space 上下文。没有端口时只发布空执行器表和空上下文源。 */
export const SPACE_REMOTE_HOST_PORT_ID = "actspace.host.space-remote" as const;

/**
 * 只提供来访任务的执行器。工具名由 space-tools 统一登记。
 * 工具的名字、说明和参数来自 `@actspace/tool-space/definitions`，和本机 Worker 是同一份。
 */
export const manifest = defineBuiltinPluginManifest({
  display: { title: "服务器 Space 工具", description: "服务器上的 Space 成员用的消息、看板和发文件工具，经电脑执行", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: TOOL_SPACE_REMOTE_PLUGIN_ID, version: "0.1.0", name: "ActSpace Space Tools (server)",
  entry: { entryId: "space-remote", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["space.service", "session.runtime", "context.assembly"],
  contributions: { services: ["context.source.space-remote", "tools.space.visitors"], tools: [], prompts: [], events: [] },
});
