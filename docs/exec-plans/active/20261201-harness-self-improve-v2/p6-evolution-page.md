# P6 自进化页和桌面端接线（分工计划，Opus）

设计：[V2-03](../../../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md) 全文。样子以 `docs/design-docs/frontend/harness-self-evolve-demo.html` 的 D1 版为准。视觉规范：`docs/design-docs/frontend/front-视觉token规范.md`。

和 P5 同一批做。只按 P0 的契约写，不等 P5；测试里用假的 `harness.evolution`。

## 做什么

1. **主进程接线**，照 `plugins.getBundles` 现在的走法：
   - 在 `apps/desktop/src/main/harness-evolution/` 下新建 IPC 处理文件，通过 runtimeRegistry 拿到 `harness.evolution` 服务。参考 `apps/desktop/src/main/plugins/plugins-ipc.ts`，以及 `main/index.ts` 第 271–276 行。
   - 入参校验加在 `apps/desktop/src/main/ipc/guards.ts`。
   - Host 没启动时，返回明确的"不可用"。
   - 推送：订阅服务的 `subscribe`，经由事件通道 `harnessEvolutionChanged` 发给渲染层，照 `reviewChanged` 的做法。
2. **渲染层**：
   - 左侧入口：`Sidebar.tsx` 在「扩展」下面加「Harness 自进化」，`SidebarView` 加 `"evolution"`，有待审核时显示数量。
   - 页面组件放在 `apps/desktop/src/renderer/components/harness-evolution/`：页头和 `⋯` 菜单、运行卡片、待审核列表（展开、三个标签页、拒绝理由、5 秒撤销）、处理中的修改、历史、运行设置对话框、空状态。每一条以 V2-03 第 3 节为准。
   - diff 复用 `FileDiffBlock.tsx` 的 `UnifiedDiffLines`；按钮、菜单、对话框、Tabs 用现有的基础组件。
   - 收到推送后，重新拉 `overview()` 和 `listEdits()`。
   - 依据里的会话链接，用现有的打开会话的方式打开。
3. **只读的轨迹视图**：打开带 Harness 工程师标记的会话时，输入框不可用，并写明"这是 Harness 工程师的运行记录"（V2-03 4.2）。
4. **5 秒撤销**：决定先留在页面上，5 秒后才发给 Host。离开页面或关闭窗口时，没发出去的立刻发出。

## 能改

- `apps/desktop/src/main/harness-evolution/`（新建）、`apps/desktop/src/main/index.ts`（只加注册的几行）、`apps/desktop/src/main/ipc/guards.ts`
- `apps/desktop/src/preload/`（如果桥接需要）
- `apps/desktop/src/renderer/components/harness-evolution/`（新建）、`apps/desktop/src/renderer/api/harness-evolution.ts`（新建）
- `apps/desktop/src/renderer/components/Sidebar.tsx`、`App.tsx` 里加页面视图和只读会话的那几处，以及输入框组件里禁用的那一处
- 以上的测试

不能改：P0 的契约（要改就报告）、`packages/`。

## 不做

- 远程 Host。
- 列表上的标签、图标、元数据行，也不做批量操作（V2-03 第 7 节）。
- 修改 demo 文件。

## 验证

```sh
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm check:frontend-tokens && pnpm check:renderer-bridge && pnpm check:ipc-channels
```

预期全部通过。组件测试用假服务，覆盖这些情况：
- 列表和展开。
- 拒绝的理由框，按回车提交。
- 5 秒内撤销，不发请求；超过 5 秒，发出一次；离开页面时立刻发出。
- 处理中的四种状态和它们的按钮。
- 运行卡片的四种状态。
- 空状态。
- Host 不可用。
- 推送来了以后刷新。

截图对比 demo 的工作放在 P7，本包不做。
