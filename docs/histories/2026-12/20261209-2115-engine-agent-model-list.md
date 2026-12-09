## [2026-12-09 21:15] | Task: 外部引擎 Agent 的模型列表改从引擎自己读

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI，macOS 本机`

### 📥 User Query

> Space 成员面板里打开 Claude Code 的「设置」，模型下拉是 ActSpace 的模型列表。引擎 Agent 有自己的模型，应该从 `claude` 命令里读。

### 🛠 Changes Overview

**Scope:** `packages/external-engine/engine-driver`、`apps/desktop`（renderer）、`docs/design-docs/多智能体协作`

**Key Actions:**

- **成员设置弹窗**：`MemberSettingsDialog` 对 `agt_claude-code` / `agt_codex` 改成引擎自己的「模型」「推理强度」两个下拉，点「保存」才存 `engineModel`；不显示「配置」区，名字旁加「临时」。之前存的是 `model`，引擎根本不读。
- **共用选项逻辑**：`EngineConfig.tsx` 抽出 `useEngineModelPicker` 和 `EngineListFailure`，名册详情和弹窗共用。
- **Claude 模型列表**：驱动的 `listModels("claude-code")` 不再写死 `fable/opus/sonnet`，临时起 `claude` stream-json，读 `initialize` 回包的 `models`（跳过 `default`，名字取说明里「·」前那段，强度用每个模型的 `supportedEffortLevels`），读完就关；10 秒内拿不到返回空列表，界面给「重试」。本机实测 238 ms，列出 Opus 5.5 / Fable 5.2 / Sonnet 5.5 / Haiku 5.5。
- 假 `claude` 的 `initialize` 回带四种形状的模型，加 `model-error` / `model-timeout` 剧本；mock 的 Claude 列表改成真实形状。

### 🧠 Design Intent (Why)

引擎的模型来自引擎自己的账号，和 ActSpace 的模型连接是两份列表。`claude` 没有列模型的子命令，但握手回包本来就带账号能用的模型和各自的推理强度，握手不调模型、不留会话记录，和 Codex 的 `model/list` 同一个做法。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Electron 里打开成员「设置」弹窗的实际样子。

### 📁 Files Modified

- `packages/external-engine/engine-driver/src/{claude,index,protocol}.ts`、`src/test/driver.test.ts`、`src/test/fixtures/fake-claude.mjs`、`README.md`
- `apps/desktop/src/renderer/components/space/dialogs/MemberSettingsDialog.tsx`
- `apps/desktop/src/renderer/components/space/roster/EngineConfig.tsx`
- `apps/desktop/src/renderer/mock/space-handlers.ts`、`test/space-engine-agent.test.tsx`
- `docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md`、`front-space-V1-界面规范.md`
