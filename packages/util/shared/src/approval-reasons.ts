// 通用确认句由动作和按钮表达；工作区外、敏感文件由路径和授权范围表达。
const SILENT_APPROVAL_REASONS = new Set([
  "The requested file is outside the workspace.",
  "This file may contain credentials and requires one-time approval.",
  "Allow Bash to run this command once?",
  "Allow this file to be deleted once?",
  "Bash command requires approval",
  "delete_file is a destructive file operation and requires approval.",
]);

/** 过滤换行拼接的已知审批原因，未知原因保留原文；工作量只与本次原因文本长度成正比。 */
export function getApprovalReasonNotes(reason?: string): string[] {
  return (reason ?? "").split("\n").map(item => item.trim()).filter(line => line && !SILENT_APPROVAL_REASONS.has(line));
}
