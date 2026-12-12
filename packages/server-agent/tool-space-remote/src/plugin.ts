import { getService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { publish } from "@actspace/context-assembly";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { createInertSpaceRemoteSource, createSpaceRemoteSource } from "./context.js";
import { SPACE_REMOTE_HOST_PORT, SPACE_REMOTE_SESSIONS_VIEW } from "./port.js";
import { registerSpaceRemoteTools } from "./tools.js";

export const inject = Object.freeze(["tools.runtime", "session.runtime", "context.assembly"]);
const CONSUMER = "Space remote tools plugin";

/**
 * 只在服务器的 Host 提供了 `actspace.host.space-remote` 端口时工作（桌面端没有这个端口，本机成员用 `tool-space`）。
 * 工具对所有会话登记一次，上下文源按会话文件头的 `space` 决定给谁；执行时再核对一次。
 */
export function apply(ctx: CordisContext): void {
  const port = getService(ctx, SPACE_REMOTE_HOST_PORT);
  if (!port) { publish(ctx, "space-remote", () => createInertSpaceRemoteSource(), ["main"]); return; }
  const sessions = requireService(ctx, SPACE_REMOTE_SESSIONS_VIEW, CONSUMER);
  const tools = requireService(ctx, TOOL_RUNTIME_SERVICE, CONSUMER);
  const registrations = registerSpaceRemoteTools(tools, sessions, port);
  ctx.effect?.(() => async () => { for (const handle of registrations) await handle.dispose(); }, "space-remote.tools");
  // 不限角色：分叉出来的子智能体不是 Space 成员，也要把四个同名工具滤掉。
  publish(ctx, "space-remote", () => createSpaceRemoteSource(sessions, port));
}
