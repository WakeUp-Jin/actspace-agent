# 会话附件可以打开，外部打开菜单显示应用图标

## 用户诉求

把工作区外的文件作为附件发给 Agent 后，回复里的文件名可点但打开只得到「无法打开这个文件。」，外部打开菜单里任何应用都打不开，图标是通用线性图标；用户消息里的附件卡片不能点。

## 主要改动

- 「在外部应用中打开」菜单显示应用真实图标：main 从应用包取缩略图并按应用缓存（服务边界重构时丢掉了加载器）。
- 新增 `sessions.openAttachment`：本机会话的附件导出一份带原文件名的临时副本后用系统应用打开，制品原件不交给外部应用。
- 用户消息的文件附件卡片可点；回复里的文件名在工作区没有时，回退到同名附件。
- 读不到的文件提示「文件不存在或已被移动。」，该 Tab 不再显示外部打开菜单。

## 设计取舍

- renderer 只传 `sessionId` 和 `artifactId`；`workspaces.resolvePath` 除登记的工作区外也认本机会话自己的目录（如 worktree），和右栏读文件同一条规则；会话目录之外和 Host 私有目录仍拒绝。
- 每次打开都建新的临时目录，避免覆盖用户在旧副本里的修改；临时文件交给系统清理。
- 图标不用 `app.getFileIcon`：它在 macOS 上按扩展名取图标，所有应用长得一样。

## 未验证与遗留

- 已在 Electron 里验过附件卡片、回复文件名、菜单图标，以及在会话目录里选 Finder 打开（应用返回成功）。没有看到外部应用窗口本身，兜底对话框没验。
- 同名附件只在当前已加载的会话消息里找，更早未加载的轮里的附件匹配不到。

## 关键文件

- `apps/desktop/src/main/session-attachment-service.ts`
- `apps/desktop/src/main/workspace-open-service.ts`
- `apps/desktop/src/renderer/components/conversation/use-workspace-file-links.ts`
- `apps/desktop/src/renderer/components/messages/UserMessage.tsx`
