## [2026-12-13 14:00] | Task: 修复新 Host 请求 contextWindow 永远为 null

### 🤖 Execution Context

- **Agent ID**: `sonnet-worker`
- **Base Model**: `Sonnet 5.5`
- **Runtime**: `Claude Code`

### 📥 User Query

> 桌面端上下文面板分母一直是「—」。通过「获取可用模型」添加的 DeepSeek 模型 definition.contextWindow 为 null，providerFacts 里有值；Host 路由每次请求的 contextWindow 要用模型的有效值。

### 🛠 Changes Overview

**Scope:** `packages/host/agent-host`、`packages/llm/llm-service`、`packages/llm/llm-pi-ai`

**Key Actions:**

- **有效值函数共用**：`model-settings.ts` 抽出 `effectiveModelDefinitions(models)`，`ModelSettingsView.getModelSnapshot()` 和 Host 的 `connectionTable` 共用同一套合并（用户修改 > 服务商数据 > 内置目录）。
- **请求带有效值**：`HostModelRouter.prepare` 把有效 `contextWindow` 写进 prepared request，自动压缩阈值和工具输出预算重新生效；设置变更时 `prepareModels` 换表一并更新。
- **传给 pi-ai**：有效的 maxOutput、输入模态、是否可思考作为 `modelFacts` 随每次调用传入；未知项不传，沿用 pi-ai 默认。`PiAiModelFacts` 的 `input`、`reasoning` 改为可选。

### 🧠 Design Intent (Why)

adapter 返回了 prepared，`service.ts` 的 `resolveModelFacts` 兜底不会执行；而 `connectionTable` 读的是原始 definitions，`contextWindow` 为 null。有效值只在设置视图里合并过，运行时路径没有用。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只跑了自动化测试，没在 Electron 里看上下文面板分母和真实 DeepSeek 请求。
- **遗留**：无。

### 📁 Files Modified

- `packages/llm/llm-service/src/model-settings.ts`
- `packages/host/agent-host/src/node-ports/model-connection.ts`
- `packages/host/agent-host/src/node-ports/model-router.ts`
- `packages/host/agent-host/src/node-ports/llm-adapter.ts`
- `packages/llm/llm-pi-ai/src/pi-ai-stream.ts`
- `packages/host/agent-host/src/test/model-router.test.ts`
