## [2026-12-05 02:58] | Task: 释放已结束轮次的提示词来源缓存

### 🤖 Execution Context

- **Agent ID**: `f7-heap`
- **Base Model**: `gpt-6.1-sol`
- **Runtime**: Codex 本地共享工作区

### 📥 User Query

> 修复 F7 Space 多轮协作后的主进程堆增长；先红测试再绿，保留同轮来源稳定性和 256 项兜底。确认子 Agent、侧边对话及压缩不会因提前清理破坏提示前缀；不重启开发版、不提交。

### 🛠 Changes Overview

**Scope:** `@actspace/prompt`

- 来源适配器传递 Session 身份，缓存键包含 Session/工作区/Turn/Chat。
- 在 Session 的实际 `turn/end` 通知后释放匹配轮次，保留 256 项先进先出兜底；清理扫描最多 256 项，不读取会话历史。
- 跨会话同 Turn 标识隔离，防止 fork 的合成结束事件清掉仍运行的父轮缓存。
- 新增回归测试覆盖六种结束原因、多轮释放、同轮及加载中复用、交错轮次、Agent/Chat、生产适配器和缺失通知的容量上限；同步包 README。

### 🧠 Design Intent (Why)

旧缓存以 Turn 为键持有完整来源与 Skill 正文，轮次结束仍保留，直至 256 项淘汰或 Service 销毁。同轮 rules/skills 与后续 Step 需要复用来源，故保留轮内缓存，只调整归属和释放时机。使用实际结束事实，覆盖失败、取消和恢复；不使用只覆盖正常完成与步数上限的 turn-stopping 钩子。UserContextTexts 仍只保留最新来源，不累计旧轮次。

验证：最终测试套件在旧实现上实际 9 项失败，修复后 prompt 38 项通过；相关包 226 项和 runtime 定向 5 项通过。prompt typecheck、依赖构建、仓库 lint、热路径检查、规模覆盖检查与文档检查通过。独立 Node 双 GC 合成对照：60 轮各生成约 1 MiB 正文，修复释放组增长 0.14 MiB，缺失结束通知对照组增长 60.17 MiB。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：遵守不重启限制，本轮没有在修复版 Electron 中跑真实 DeepSeek Space 30 轮。需在协调重启后复用 F7 路线，在基线、10/20/30 轮及空闲 5/15 分钟分别双次 GC，比较主/渲染堆与 RSS；不能把 Node 合成结果当作 Electron 已通过。
- **遗留**：缺失结束通知或未提供 Session 身份的离线调用仍由原 256 项上限兜底；不改变该异常路径策略。没有发现必须随本次扩大处理的同类缓存。

### 📁 Files Modified

- `packages/context/prompt/src/plugin.ts`
- `packages/context/prompt/src/context-source-support.ts`
- `packages/context/prompt/src/test/turn-cache.test.ts`
- `packages/context/prompt/README.md`
