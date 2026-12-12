import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";

export const TOOL_SPACE_REMOTE_PLUGIN_ID = "actspace.tool-space-remote" as const;
/** Host 端口：服务器的 Host 提供（反向通道、文件快照、每轮 Space 上下文）；不是服务器的 Host（比如桌面端）没有它，插件什么也不注册。 */
export const SPACE_REMOTE_HOST_PORT_ID = "actspace.host.space-remote" as const;

/**
 * 工具在运行时才登记（有 Host 端口才有），所以清单里不列：目录里的行带 `dynamicTools`，主 Agent 的形态放行它们。
 * 工具的名字、说明和参数来自 `@actspace/tool-space/definitions`，和本机 Worker 是同一份。
 */
export const manifest = defineBuiltinPluginManifest({
  display: { title: "服务器 Space 工具", description: "服务器上的 Space 成员用的消息、看板和发文件工具，经电脑执行", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: TOOL_SPACE_REMOTE_PLUGIN_ID, version: "0.1.0", name: "ActSpace Space Tools (server)",
  entry: { entryId: "space-remote", behavior: "./plugin.js", required: false },
  host: { required: [], optional: [] }, frontend: null,
  injects: ["tools.runtime", "session.runtime", "context.assembly"],
  contributions: { services: ["context.source.space-remote"], tools: [], prompts: [], events: [] },
});
