import type { PermissionMode } from "@actspace/shared/runtime-v2";

export const PERMISSION_MODES = ["default", "auto-review", "full-access"] as const satisfies readonly PermissionMode[];

/** 文案和桌面端 permissionModeLabel 一致。 */
export function permissionModeLabel(mode: PermissionMode): string {
  return mode === "auto-review" ? "替我审批" : mode === "full-access" ? "完全权限" : "自动";
}

export const PERMISSION_DETAIL: Readonly<Record<(typeof PERMISSION_MODES)[number], string>> = {
  default: "沙箱里的命令自动执行，其余先问你",
  "auto-review": "由审核模型替你判断，拿不准再问你",
  "full-access": "命令不在沙箱中运行，不再询问",
};

/** 切到「完全权限」前的确认文案，与桌面端 FULL_ACCESS_CONFIRM 一致。 */
export const FULL_ACCESS_CONFIRM = { title: "开启完全权限？", description: "Bash 命令将不在沙箱中运行，可直接修改本机文件。" } as const;
