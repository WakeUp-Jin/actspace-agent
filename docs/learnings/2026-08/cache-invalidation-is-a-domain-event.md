# 缓存失效应该是领域事件

## 问题

同一份底层状态常被多个界面消费。例如 Git working tree 同时驱动 Environment、Composer summary 和 Review Workbench。一次 commit 后，如果只有发起操作的组件重新读取 Git，就会出现局部正确、整体矛盾的 UI：Environment 已显示 clean，Review 仍展示提交前的 diff。

这不是“少调用了一次 refresh”这么简单，而是缓存失效的所有权放错了位置。

## 为什么按钮回调不够

把刷新逻辑写在点击按钮的 Renderer 回调里，会漏掉其他 mutation 来源：

- 另一个面板执行 stage、commit 或 branch switch。
- commit 成功但 push 失败，本地状态已经改变。
- Git hook 失败，但 hook 或前置 `git add` 已改变 index。
- 多窗口同时打开同一个 workspace。

局部回调还容易形成多套刷新协议：一个组件递增 `refreshKey`，另一个直接读 Git，第三个监听 DOM event。只要其中一条链路没有接上，缓存就会分叉。

## 更稳定的模型

[工作区插件](../../../packages/workspace/workspace/src/plugin.ts)持有 Review 协调器。以强制刷新为例，`refreshSnapshot` 先解析工作区，再以 `refresh` 原因使已有结果失效，最后查询新快照。

1. 协调器取消旧查询、推进该工作区的 `generation`，清除快照、差异和文件内容缓存。
2. 插件发布 `reviewChanged`，载荷包含 `workspaceId`、`generation`、`reason`。桌面通过事件接口订阅。
3. Review 面板和摘要各自按需重查。通知只表示失效，不携带某个组件生成的旧快照。

具体刷新时机与缓存键见[Review 变更来源](../../design-docs/core-review-change-sources.md)。测试要区分“写操作已经影响状态”和“这个操作实际发出了通知”。

## 部分失败也要建模

mutation 结果不是简单的成功或失败。`commit and push` 可能 commit 成功、push 失败；commit hook 失败前，index 也可能已经被 `git add` 改变。因此失效判断要围绕“底层状态是否可能改变”，不能只看顶层 `ok`。

反过来，纯 Push 通常只改变远端跟踪关系，不改变 working tree diff。若 Review scope 只表示 `HEAD -> Working tree`，就不需要因此制造额外 generation 和 UI loading。

## 自检

- 一个 mutation 有多少个 UI 消费者？它们是否共享同一失效信号？
- 部分成功或 hook 失败时，缓存是否仍可能过期？
- 通知表达的是“数据已变化”，还是错误地携带了某个组件计算出的旧快照？
- 多窗口或后台 mutation 是否能触发同一条刷新链路？
