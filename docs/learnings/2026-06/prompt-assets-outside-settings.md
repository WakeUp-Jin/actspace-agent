# Prompt 是运行时资产：按“给谁用”分模块，长文本做文件资产而非 Settings

合并自：Prompt assets need module boundaries、长文本 Prompt 适合做文件资产不适合塞进 Settings。

关联：`docs/histories/2026-05/20260525-1046-centralize-agent-prompts.md`、`docs/histories/2026-06/20260602-1048-system-prompt-path-settings.md`

> 早期实现允许指定提示词文件路径。现在设置页通过 Host 编辑数据根目录下的 `AGENTS.md`。项目规则、上下文插件和可演化文本各有自己的来源，见[上下文引擎](../../design-docs/上下文管理引擎设计/agent-context-engine.md)与[文本条目和上下文文件](../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)。

Prompt 不是随手的字符串字面量：一旦影响 Agent 行为、工具输出质量、provider 辅助调用，就要有像代码一样明确的模块边界，也要有像资产一样明确的存放位置。

## 1. 先问“这条 prompt 是给谁的”

- 主模型行为 → 主 Agent prompt（稳定的身份与行为）。
- 辅助模型行为 → 紧挨该能力组的 helper prompt（内部薄调用，如 Kimi 辅助）。
- 运行时事实（会话状态、工具定义、用户/会话级指令）→ context 模块或工具输入，不写进静态 prompt 文件，否则过时且难测。
- Provider 协议细节 → 留在 adapter/client。

硬编码 prompt 容易写、难运维：行为藏进无关文件、review 噪音大、稳定规则与动态状态混在一起。陷阱：把工具协议细节放进主系统提示词（主模型被迫知道不必要的实现细节）；把用户/会话事实写进静态文件；设计文档里保留旧 prompt 路径——在 agent-first 仓库里过期文档和过期代码一样有害，因为后来的 agent 会照着做。

## 2. 正文与设置分开维护

长文本需要单独的读写、迁移和错误处理。设置视图返回的 `systemPromptPath` 指向 `<dataRoot>/AGENTS.md`，提交其他路径会被拒绝。不能靠编辑通用设置改变位置。

- `settings.readSystemPrompt` 读取文件，文件不存在时返回空正文。读取要求普通单链接文件，最大 1 MiB。
- `settings.writeSystemPrompt` 校验内容字节数，通过临时文件和设置版本提交。入口见 [Host 设置方法](../../../packages/host/agent-host/src/settings-methods.ts)。
- 设置页能读到的文件只是一份规则来源。实际请求还要看模式、项目链、长度限制和生效时机。检查依据见[运行时检查](runtime-inspection-reuses-runtime-loaders.md)。

改契约时要同步修改 renderer 的 mock 与测试，避免只在真实 Host 上出现差异。

## 自检

1. 这条 prompt 是给主模型、辅助模型，还是应该作为运行时事实注入？
2. 设置是否区分只读的路径展示和正文写入？路径、大小、空文件和版本冲突是否有测试？
3. 怎样核对一次真实请求实际带了哪些规则？
