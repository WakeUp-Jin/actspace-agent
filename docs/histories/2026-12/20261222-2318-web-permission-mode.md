## [2026-12-22 23:18] | Task: 修复 Web 权限切换并按手机端清单回归

### 🤖 Execution Context

- **Agent ID**: `Codex`
- **Base Model**: `GPT-6`
- **Runtime**: `Codex Desktop / macOS`

### 📥 User Query

> 保留设备配对和现有网页地址。从 main 新建独立 worktree，解决手机端权限切换报错，按验收计划检查并修复发现的问题，验证后走 PR。

### 🛠 Changes Overview

- Web 切换权限只发 `permissionMode`，不再附加 Agent 模式版本号。补上真实 Host 拒绝旧参数、接受新参数、重启回读和恢复自动的测试。任务配置继续校验自己的版本号。
- 让模型和权限按钮可以再次点按收起，短视口下能滚动到菜单两端。移除服务器后返回一次就能离开设置。
- 按服务器配对隔离新指令，防止创建回包跳错服务器。发送后只清理提交的草稿，保留等待期间输入的下一条。
- 修复审批面板下滑、整批收起和排队数量。服务事件先到时保留正在提交的卡片，等回执后显示结果再切到下一项。
- 安全上下文首次启用 Service Worker 时保留页面输入，预缓存构建生成的脚本和样式。普通 HTTP 入口仍用浏览器快捷方式。
- 把手机端 34 项验收点纳入常驻前端验证文档，更新客户端规范、发布记录，关闭旧的权限版本号待办。真机验收说明改为只清理临时会话和配对，保留已有服务。
- 12 月 23 日同步主分支。菜单和面板沿用新的 `cn`，保留再次点按和下滑收起逻辑。jsdom 升级后默认匹配宽屏，手势测试改为分别指定窄屏与宽屏，验证同一次下滑只在窄屏关闭面板。

### 🧠 Design Intent (Why)

Host 收紧了 `sessions.update` 参数校验，旧的 Web 测试却仍在断言带版本号的权限请求。补上跨进程验证，让接口变化能在测试中暴露。用延迟回包、跨服务器切换和多条审批同时到达的场景验证界面中间状态。

### Unverified & Leftovers（未验证与遗留）

- Chrome Computer Use 重现旧错误，并复验替我审批、刷新、取消完全权限、模型独立、菜单、主题、拒绝与多项排队。Chromium 和 WebKit 自动化在隔离 Host 上补验三档权限及短视口。真实服务器只在临时会话验证自动与替我审批，之后恢复自动、归档会话并撤销临时配对。
- 解决冲突后，Web 223 项测试通过。Chromium 和 WebKit 在隔离 Host 上复验菜单再次收起、权限刷新和整批关闭审批，Chromium 另验顶部下滑、跨服务器审批和队列顺序。
- 未使用实体手机安装快捷方式或调起系统软键盘。浏览器触控、视口和本机离线缓存测试不覆盖这几项。没有变更传输方式、认证或服务器上的 Agent。

### 📁 Files Modified

- `apps/web/src/sessions/use-composer.ts`、`apps/web/src/pages/session/`、`apps/web/src/pages/sessions/`
- `apps/web/src/pages/approvals/`、`apps/web/src/ui/`、`apps/web/src/app/router.ts`、`apps/web/src/styles/session.css`
- `apps/web/src/pwa/`、`apps/web/vite.config.mts`、`scripts/test/host-process.test.mjs` 及相关回归测试
- `docs/FRONTEND_VERIFICATION.md`、`docs/design-docs/frontend/front-web-pwa客户端规范.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/todo.md`、`docs/releases/feature-release-notes.md`
