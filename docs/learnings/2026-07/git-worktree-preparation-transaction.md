# Git Worktree 在创建会话时准备，首条消息只提交一次

## 核心问题

聊天应用里的“Workspace”通常是用户长期选择的项目，而 Agent 真正运行时需要的是一个确定的 execution root。使用 Git worktree 后，两者不再是同一个目录：侧栏和 Recents 应继续指向源项目，工具、系统提示词和文件访问则必须绑定到新 worktree。

## 正确顺序

1. 桌面端新建会话先保留草稿，允许用户选择服务、工作区、分支和运行位置。首次发送时才请求创建。
2. [Host 创建会话](../../../packages/host/agent-host/src/plugins/sessions.ts)先调用工作区服务 `prepare`，取得实际工作目录和 worktree 信息，交给 `createMainSession`。直接调用会话创建接口时也走这条路径。
3. 若 `createMainSession` 抛错，Host 会调用 `prepared.rollback()`。后续设置标题、模式或提交消息失败有各自的恢复方式，不能假定会一起回滚。
4. 创建完成后才向这个会话提交输入。首次发送可能包含多个操作，重试前先分辨哪一步成功了。

## 容易踩的坑

### 先写用户消息再恢复上下文

早期 ContextManager 恢复时若已读到当前输入，Agent 再注入一次，模型就会收到两份。当前通过[任务接纳与领取](../../design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md)追踪同一提交。复验时要分别检查会话数、工作树数和模型收到的消息数。

### 只创建目录，不验证 Git identity

核对生成分支、HEAD、Git 公共目录和实际工作目录。**回滚要求**是只处理本次明确创建的资源，保留既有目录、分支和用户改动。[当前实现](../../../packages/workspace/workspace/src/workspace-git-context-service.ts)在分配时查路径和分支是否可用，失败清理却可能强制移除工作树、分支和生成目录，未再次核对归属和脏状态。要单独验证检查后发生冲突或已有新写入的情况。

### 把 worktree 注册为普通 Workspace

这样会污染 Recents，并让用户误以为临时执行目录是长期项目。更稳定的模型是：Session 保留 source workspace identity，同时单独持久化 execution root 和 worktree metadata。

## 可迁移结论

任何会改变 Agent 文件系统视图的动作，例如容器挂载、远程 checkout、临时 sandbox，都应在 Agent dependencies 创建前完成，并以“用户上下文身份”和“实际执行位置”两个字段建模。这个边界比具体使用 Git worktree 更重要。
