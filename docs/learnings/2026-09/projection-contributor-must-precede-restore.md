# Projection Contributor 要先于恢复注册

这次把 Todo 从 Core Journal 移到独立插件时，关键并不只是搬走 reducer，而是确定 **领域投影何时进入同一个 Session registry**。

一个 Session 的 checkpoint 会保存每个 projection key 的状态和版本。恢复时 registry 根据当前已注册的 definition 逐项核对 checkpoint。如果 `todos` 在恢复后才注册，checkpoint 无法判断它该从哪个版本恢复；即使临时从当前 Journal 重放，也会让同一 Session 的其它投影处于不同时间点。

正确顺序是：插件启动时注册 Contributor；Runtime 为 Session 创建 registry；安装通用 facts；按确定顺序应用所有 Contributor；然后才读取 checkpoint 或重放 Journal。Contributor 只提交纯 `init/apply/view` definition，不自己订阅事件或保存第二份快照。这样 checkpoint 失效时，同一个 registry 可以从 Journal 重建全部投影。

```text
Behavior 启动 → registerContributor(todo)
Session 读取 → createRegistry → registerSessionFacts → applyContributors
             → restore(checkpoint) 或 replay(Journal)
```

这里的顺序针对每次打开或读取会话。[投影服务](../../../packages/session/session-projection/src/plugin.ts)允许 Harness 在首次应用后注册新 ID，供之后打开或读取的会话使用，已建好的 registry 不会自动增加该投影。多个 Harness 使用同一 ID 时，键和状态版本必须一致。缓存缺少新键时需要重建。

关闭 Todo 工具、停用 Todo 投影和从组合中移除事件 codec 后果不同。[启动种子](../../../packages/core/runtime/src/plugin-catalog.ts)通过禁用条目保留旧事件的解码能力。移除必需的 codec 则可能让已有会话无法继续运行。

自检时看两条证据：有 `todos` 行的 checkpoint 可以冷读；删除 checkpoint 后由同一 Journal 重建的 `todos` 完全相同。这比只测试单个 reducer 更能证明时序契约。

来源：2026-09-28 Tool 插件边界拆分与 Todo 领域迁移；设计入口见 `docs/design-docs/agent-plugin-runtime/agent-tool-plugin-boundaries.md`。
