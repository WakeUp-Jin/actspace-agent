# 契约矩阵生成与检查边界

矩阵是源码声明的审计视图，不是第二套 Runtime 配置，也不证明所有声明都在某个 Profile 中激活。

## 来源和产物

`scripts/contract-matrix/source-registry.mjs` 明确列出 package、manifest、Service metadata、组合与验证来源；领域事件的声明文件与 Harness event checker 共用清单。生成器不启动插件、不访问用户数据、不调用 Provider。

`pnpm gen:contract-matrix` 更新 `artifacts/agent-contract-matrix.json` 与本专题的[生成文档](agent-contract-matrix.generated.md)；JSON 位于整体 Git 忽略的 artifacts；`pnpm gen:contract-matrix --check` 校验源码并比较已提交 Markdown 字节，不要求 JSON 存在。禁止手改生成文档。生成文档只随声明变化：改到矩阵读取的声明（事件、服务、manifest、组合、`package.json` 的 exports 与依赖）才需要重新生成并提交，只改注释或声明以外的代码不用。无 artifacts 正例、只改注释不过期的正例、声明漂移反例及 JSON/Markdown 两次生成一致性由测试覆盖。

- Package/exports/dependencies 来自 package.json。
- Plugin 身份、提供和注入声明及能力取自注册表指定的 manifest 源文件。实际加载范围查[插件清单](../../../packages/core/runtime/src/plugin-catalog.ts)和本次 Boot 的禁用列表。
- Service 表合并既有领域 metadata 与 manifest 中尚未列出的服务；后者标为 `declared`。人工 consumer/publicSurface metadata 是阅读提示，不是调用图证明。
- Session 核心与扩展集合来自 [core-codecs.ts](../../../packages/session/session-journal/src/core-codecs.ts)。14 个核心类型包含只用于旧日志的 `assistant/chunk`。新写入字段与顺序查[事件模型](agent-spec-dsh-event-model.md)。Loop 干预与经典通知来自 event-contract，领域生命周期的 `@mode` 来自各自声明。
- 八个干预点的名字来自 event-contract，payload 和结果的类型契约来自分发它的包（`packages/core/agent-loop/src/hooks.ts`、`packages/core/tool-runtime/src/hooks.ts`）。每个干预点那一行同时列出这两个来源；找不到契约，或者契约的模式（waterfall / serial）和目录里登记的不一致时，生成失败。
- Host 和默认 Harness 的装配与构建见[插件组装与任务执行链](agent-spec-dsh-plugin-assembly-and-agent-startup.md)。

## 实际检查

[生成器](../../../scripts/contract-matrix/generate.mjs)核对源文件、重复身份、必要字段、相对 sourceRef、digest 格式及声明集合。测试覆盖注册表所约定的包和 manifest 文件范围、来源失效与错误 mode。阅读矩阵时有三处已知限制。

| 矩阵中的现象 | 如何核对 |
|---|---|
| 插件 ID 显示为 `COMPUTER_USE_PLUGIN_ID` 等常量名，或查不到某个条目 | 生成器按注册路径和源码文本提取字段，未必能解析外部常量，也不会自动收齐同文件的多个定义。用清单行和实际导入的 manifest 查运行时标识 |
| `llm/retry`、`llm/retry-started` 的 producer 为 `none` | 生成器按事件类别赋值。两者在 [Loop](../../../packages/core/agent-loop/src/loop.ts) 都有写入点。`none` 不能证明没有生产者 |
| `agent.runtime` 的消费方列有 `desktop.app` | 该名称来自[服务元数据](../../../packages/composition/cordis-adapter/src/service-contract.ts)的遗留声明。桌面端使用独立 Host 服务，实际装配见[应用服务契约](agent-spec-plugin-runtime-abi.md)第 13 节 |

要改表值，先核查注册表、声明或生成逻辑，再重新生成并运行 `node scripts/contract-matrix/generate.mjs --check`。生成一致只说明产物匹配生成器。

真正的 manifest admission 在 `validatePluginManifest` 内检查贡献的服务与所有 behavior 提供集合一致，支持多 behavior，而不是要求每个 behavior 提供全部服务。实际激活导出仍由 behavior loader 检查。

事件字面量分发与 `@mode` 交叉验证由 `pnpm check:harness-events` 执行，它还检查干预点的监听器是不是经 `onHook` 注册（直接写 `ctx.on("干预点名字", …)` 的报错）；依赖边界/exports 由包守卫与构建检查，Host ceiling 和组合合法性由真实 composition admission 测试承担。

未实现：任意动态调用的完整 producer/consumer 图、sourceRef 的 TypeScript symbol 解析、所有 Profile 的全语义证明。`sourceDigest` 只写进本地 JSON，不写进提交的 Markdown：它按全部源文件的全文计算，写进去的话改一行注释也会让生成文档过期；生成文档是否过期只由 `--check` 的整份比对决定。测试源存在也不等于该测试本轮运行或真实 Electron/Provider 验收通过。

旧计划要求的第二套全域语义引擎取消，不把取消的设计写成能力已实现。
