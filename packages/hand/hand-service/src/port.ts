import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { ToolPreparedEnvironment } from "@actspace/tool-runtime";

/** Host 给手服务的端口。没有这个端口的 Host 不提供手服务。 */
export const HAND_HOST_PORT_ID = "actspace.host.hand" as const;

export type HandHostPort = {
  /** 服务器配置里的工作区；手会话和工具的工作区都用它。 */
  readonly workspaceRoot: string;
  /** 主 Agent 用的那份基础执行环境（能力集、产物、文件解析）。手服务在上面换掉权限模式、审批、授权和记录。 */
  readonly toolEnvironment: Omit<ToolPreparedEnvironment, "journal">;
  /** 直连设备的权限上限。服务间连接的上限按当前配对读取。 */
  readonly permissionCeiling: PermissionMode;
  /** 插件清单中标了 handExcluded 的工具，包括 remote_hand 自身。 */
  readonly excludedTools: readonly string[];
  /** 测试用：断线后等设备重连的时间，默认 30 秒。 */
  readonly disconnectGraceMs?: number;
};

/** 双方都是「完全访问」才按完全权限判断，自动审核由调用方负责。 */
export function clampPermissionMode(requested: PermissionMode, ceiling: PermissionMode): PermissionMode {
  return requested === "full-access" && ceiling === "full-access" ? "full-access" : "default";
}
