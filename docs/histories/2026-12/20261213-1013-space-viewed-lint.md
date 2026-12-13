## [2026-12-13 10:13] | 明确 Space 已读状态的异步写入

### 执行环境

Codex（GPT-6），fix-b，Node.js 22，pnpm 和 Biome。

### 用户诉求

清除 Space 服务中三处未显式处理 Promise 的 lint 诊断。

### 改动与原因

三处调用显式用 `void` 忽略原 Promise。`#persistViewed` 内部已有失败处理和按 Space 排队的写入。结果更新仍等待处理过错误的队列，已读标记仍异步保存。

### 验证与遗留

三条诊断消失。全仓 lint 另有一处无关的测试变量未使用。未启动桌面端。

### 关键文件

- `packages/space/space/src/service.ts`
