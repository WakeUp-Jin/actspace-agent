## [2026-12-05 11:21] | Task: 修复远端待审批工具的重连恢复

### 🤖 Execution Context

- **Agent ID**: `fix-f4`
- **Base Model**: `GPT-6 (Codex)`
- **Runtime**: `Codex / hc 协作终端`

### 📥 User Query

> 真实桌面通过远端 Agent 服务器连接时，待审批 Bash 卡在断网自动重连后丢失原命令、标题和理由，已完成的思考标题也退回 Thinking。先证明根因、获批后红绿测试修复，不修改服务器、协议或 UI 占位逻辑。

### 🛠 Changes Overview

**Scope:** Desktop、client live；分为两个可独立评审的改动单元，未提交。

- **A / 审批恢复**：远端 `listPendingApprovals` 通过已有 `sessions.tool` 读取 accepted `tool/call.args` 构建真实 preview，保留执行环境和审批路由；三个理由出口读取结构化 `reasons[].message`。本机恢复路径原本已读取真实 args，补强本机 Bash 输入回归断言。远端冷启动与网络重连共用此入口。
- **B / 思考状态**：同一 run 的 recoveredReset 保留本机已完成思考及计时，和 durable / 未定稿底稿去重，只装饰返回块；新 run、未完成思考和结束 run 不继承旧计时，不写入持久事实。
- 同步会话数据流、实时流协议说明和思考展示规范。生产改动限于五个文件，未修改 ThinkingBlock 或服务端。

### 🧠 Design Intent (Why)

持久日志中工具参数完整；桌面恢复错误地用空参数 preview 覆盖了 durable 卡片，手机不经过这条适配路径所以正常。流式 chunk 不持久化与此次输入丢失无关。恢复应读取按调用索引的真实事实，不能通过组件占位弥补。思考耗时只保存本机实际观察结果，不用助手消息完成时间推算。

红测试分别复现输入为空、结构化理由字符串化，以及 reset 丢失思考计时；修复后通过。桌面全包 3712 项通过、5 项跳过；最终相关 75 项通过，client 全包 158 项通过、1 项跳过；运行底层单调用索引读取规模测试通过。desktop/client 标准 typecheck、直接解析 client live 源码的 renderer typecheck、pnpm lint 与高频路径 / 规模覆盖检查通过。全部检查不执行 build。

评审补改：单条 `sessions.tool` 失败或缺少 accepted call 时，和本机恢复一致，该条使用资源摘要，不影响其他待审批卡；补两种失败与另一条完整输入并存、两条分别拒绝 / 运行的回归测试。`recoveredLiveBlocks` 恢复 readonly 入参，内部复制后返回完整序列，调用方显式使用结果，避免依赖调用方先复制数组。补改前新增用例 2 项失败，修后相关 76 项通过，desktop typecheck 与 lint 再次通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：修复后真实 Electron + 真实远端服务器的 85 秒断网、离线控件和 F5 关闭重开，由主会话按修复报告接手复验。本执行者没有操作验收运行环境、服务器或开发进程；自动化结果不等同于真实界面通过。
- **遗留**：无未实现的修复项；冷启动无本机计时仍显示未知耗时，遵循现有规范。

### 📁 Files Modified

- `apps/desktop/src/main/remote-hosts/desktop-adapter.ts`
- `apps/desktop/src/renderer/App.tsx`
- `apps/desktop/src/renderer/session/transcript.ts`
- `packages/client/client/src/live/run-state.ts`
- `packages/client/client/src/live/live-run.ts`
- 对应 desktop/client 回归测试及三份既有设计规范。
