# @actspace/prompt

提示段与模型事实的正文、规则与 Skill 的加载、来源包用的转换支持；提供 `prompt.runtime`。Prompt 只贡献内容，引擎负责组织和转换。行为规则见[上下文引擎规范](../../../docs/design-docs/上下文管理引擎设计/agent-context-engine.md)「来源」，脚本提示段见[脚本执行](../../../docs/design-docs/tool-system/agent-script-execution.md)，这里只说代码在哪。

公开入口：`.`、`./manifest`、`./plugin`、`./source-support`。

| 文件 | 内容 |
| --- | --- |
| `plugin.ts` | `prompt.runtime`（`SystemPromptService`）：按 Session/Turn 缓存规则与 Skill 的加载结果，同轮多请求复用；加载时把会话 id 传给 Host（`resolveSource(workspaceRoot, sessionId)`、`resolveUserSource(sessionId)`），Host 据此加上属于这条会话的规则；收到该 Session 的 `turn/end` 后释放，缺失结束通知时以 256 项先进先出兜底；转交 Host 的 `selectSystem`；Host 端口 `actspace.host.prompt` 的类型 |
| `host-context.ts` | 读规则文件的两条链（全局：`<dataRoot>/AGENTS.md`、`~/.agents/AGENTS.md`；项目：从 git 根到工作区，每层 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`CLAUDE.local.md`，内容相同只留一份，每条链 64 KB）、把 Space 指令插到两条链之间（`withSpaceInstructions`，id `host/space-instructions`，不读盘，内容由 Host 给）、发现 Skill（`prepareRuntimePromptSource`、`prepareUserPromptSource`）；每个规则文件的来源标识 |
| `core-contributors.ts` | 内置提示段和模型事实的正文与取舍（Agent / Chat、是否带脚本说明）。改措辞只改这里 |
| `skills/contributor.ts` | 输出本轮启用的 Skill 目录和显式选中的正文。不可用的选项通过 `UnavailableContextSelectionError` 指明失效标识 |
| `context-source-support.ts` | `./source-support`：来源包用它把 contributor 转成 Context 内容（`contribute`、`promptSourceKey`、`runtimeInfo`、`SourceFactory`） |
| `extensions.ts` | `PromptExtensionRegistry`：Host 按会话或按 Agent scope 追加来源 |
| `contributor.ts` | contributor 的类型：层、种类、必需与可选 |
| `request-snapshot.ts` | `LogicalRequestCandidate`、`PreparedRequestMetadata`：Loop 拼请求、写请求记录时用的类型。`LogicalRequestSnapshot` 只有下一行的旧路径在用 |
| `assembler.ts`、`registry.ts`、`context-bridge.ts` | 旧的 `RequestAssembler` 路径：Loop 没配 Context 来源时的回退，只有测试在用；退役见[技术债表](../../../docs/exec-plans/tech-debt-tracker.md)「上下文引擎遗留」 |

测试：`pnpm --filter @actspace/prompt test`。

来源调用传入 `sessionId`，避免 fork 复制的父轮次结束事件清掉仍活跃的父轮来源。未关联 Session 的离线调用只受 256 项上限约束。`UserContextTexts` 只缓存最新一份来源与派生结果，不保留历轮列表。结束后不再读取该轮来源；子 Agent、fork、侧边对话实际运行各有新 Turn，压缩等辅助请求直接构造输入，不复用已结束轮次的来源加载器。
