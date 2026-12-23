# Durable Retry 与发布插件准入的两个边界

这次 v2 Runtime 重构暴露出两个容易混在一起的问题：模型请求失败后的重试，和插件运行时依赖是否真的可以进入生产。它们都需要“先记录事实，再改变状态”，但所有权不同。

## Durable retry 不属于 SDK

一次 `PreparedLlmCall` 只允许一次 dispatch。这样 Adapter 的 registration、credential resolution 和 retry policy 都能绑定到同一份 request snapshot，也不会让 SDK 在模型已经观察到部分 delta 后偷偷发第二次请求。

主循环在[请求失败分支](../../../packages/core/agent-loop/src/loop.ts)决定能否重试。

1. `agent/request-error` 是钩子。失败后若已中止、出现可观察增量或不再重试，写 `assistant/message` 和 `step/end`，剔除未完成的工具调用。
2. 决定重试时写 `llm/retry`，通过持久化检查点后开始可取消的退避。等待被取消时只收束步骤。
3. 等待完成才写 `llm/retry-started`，再次通过检查点，使用同一步骤、新请求 ID 及原注册项准备新调用。新请求派发前还有自己的检查点。

重试策略、显式钩子延迟及租约边界见[调用链](../../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)第 13 节。请求记录只能证明运行时走到对应阶段，不能据此判断服务商已经收到请求。

## 依赖准入不是版本字符串检查

插件框架的准入至少要检查：exact version、ESM、public exports、types、peer dependency 形状、family root 和禁止的 HMR/旧命名空间。只检查 `name@version` 会把不同安装树误判成同一 family。

本地 vendored 或 workspace 构建包可以证明 API/lifecycle 行为，但不能证明 registry tarball 的 integrity、peer resolution、packaged Electron 的单实例依赖树。因此本地 smoke 和生产制品 gate 必须分开记录，不能用软链替代 lockfile 证据。

## 可迁移的检查问题

- 一个失败是否在发生前已经产生了可观察副作用？如果是，不能自动重试。
- 一个“依赖通过”是否同时覆盖了安装来源、导出面和制品运行环境？如果没有，只能叫候选通过。
