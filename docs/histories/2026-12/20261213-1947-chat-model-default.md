## [2026-12-13 19:47] | 让本机普通新会话使用会话默认模型

### 执行环境

Codex（GPT-6），本地工作区。

### 用户诉求

设置中已选 DeepSeek 和高思考档位，普通新会话仍显示 Claude。修复初始选择和实际首发配置。

### 改动与原因

- 旧设置接口只能表示部分模型编号。输入框改读 V4 用途绑定，按完整编号匹配可用模型，并订阅模型设置变更。对本机普通会话按用途应用思考档位，保留模型能力和用户显式选择。
- 手选模型和思考选项随当前草稿或会话保存。新建时清空上一份选择，首发创建会话时保留当前选择。已有会话继续读取保存的选择。

### 验证与遗留

使用桌面组件回归和隔离 Chromium mock 检查了冷启动、用途变更、重复新建、手选与首发配置。未连接真实模型供应商，未验证 Electron 实机或远端服务。

### 涉及文件

- `apps/desktop/src/renderer/App.tsx`、`hooks/use-chat-models.ts`、`model-selection.ts`
- `components/Composer.tsx`、`components/composer/`、`components/conversation/ConversationComposerSlot.tsx`
- `test/app-chat-model.test.tsx`、`test/model-selection.test.ts`、`test/helpers/workbench.tsx`
- `docs/design-docs/frontend/front-聊天输入框规范.md`
