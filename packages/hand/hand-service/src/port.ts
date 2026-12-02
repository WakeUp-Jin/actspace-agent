import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { ToolPreparedEnvironment } from "@actspace/tool-runtime";

/** Host 给手服务的端口。没有这个端口的 Host（桌面端）不提供手服务。 */
export const HAND_HOST_PORT_ID = "actspace.host.hand" as const;

export type HandHostPort = {
  /** 服务器配置里的工作区；手会话和工具的工作区都用它。 */
  readonly workspaceRoot: string;
  /** 主 Agent 用的那份基础执行环境（能力集、产物、文件解析）。手服务在上面换掉权限模式、审批、授权和记录。 */
  readonly toolEnvironment: Omit<ToolPreparedEnvironment, "journal">;
  /** `hand.permissionCeiling`：桌面会话的权限模式不会超过它。默认 "default"。 */
  readonly permissionCeiling: PermissionMode;
  /** 不交给桌面端的工具（需要模型的、改 Harness 自己的、把文件交给用户看的），由插件目录里的 `hand: false` 声明算出。 */
  readonly excludedTools: readonly string[];
  /** 测试用：断线后等设备重连的时间，默认 30 秒。 */
  readonly disconnectGraceMs?: number;
};

/** 桌面会话的权限模式先按服务器的上限压一次：只有双方都是「完全访问」才是完全访问，其余（包括自动审核）一律按「默认」。 */
export function clampPermissionMode(requested: PermissionMode, ceiling: PermissionMode): PermissionMode {
  return requested === "full-access" && ceiling === "full-access" ? "full-access" : "default";
}
