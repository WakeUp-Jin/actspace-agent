# G 页面（分工计划，Opus，批 0 做演示稿，批 2 实现）

设计：[V3-03](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md) 第 7.4 节。调查：**research/q9 全文**。前端规则：`docs/design-docs/frontend/front-新功能开发清单.md`（开工前必读）。依赖：批 0 只依赖设计；批 2 依赖 A 的类型和 D 填好的数据。

## 批 0：演示稿

在 `docs/design-docs/frontend/harness-v3-context-demo.html` 做一份可以切换的演示稿，用假数据，覆盖这六处：

1. 自进化页的待审核列表和历史：改动种类标签。
2. 修改详情：上下文改动一组（每个条目一行：id、方式、常驻长度变化；展开是默认文本到最终文本的对比）；回放结果（每个会话的判定、理由、打开两条轨迹）。
3. 页头或运行卡片：常驻用量（已用 / 上限）和需要处理的提醒。
4. 会话里的审批卡（主动修改，D3 一行卡）：摘要写出上下文改动，展开是文本对比。
5. 设置页的插件包行：改了几个文本条目、带了几个 Skill。
6. 上下文面板：被改过的文本标出是哪个包、追加还是覆盖。

每一处给 2–3 个方向，放在同一个文件里切换，照现有的 `harness-self-evolve-demo.html`、`plugin-edit-approval-demo.html`、`context-panel-polish-demo.html` 的视觉，和现有页面放在一起要看不出是新加的。做完交给主会话，由用户挑。

## 批 2：实现

按用户选的方向实现，文件位置见 research/q9：
- 自进化页：`apps/desktop/src/renderer/components/harness-evolution/`（`EvolutionPending.tsx`、`EvolutionHistory.tsx`、`EvolutionDetail.tsx`、`EvolutionRunCard.tsx`、`evolution-model.ts`）。
- 审批卡：`messages/PluginEditApproval.tsx`、`plugin-edit-model.ts`。
- 设置页：`extensions/PluginBundlesGroup.tsx`；主进程 `main/plugins/plugin-bundles.ts` 的 `bundleOf` 填两个新字段。设置页 Skill 来源表 `fixed-renderer-skills.ts` 加包这一种来源（B 报告过的话）。
- 上下文面板：`right-panel/context/` 和主进程的 `ContextPanelService`，读 B 写进 provenance 的信息。
- 文本对比复用 `messages/FileDiffBlock.tsx` 的 `UnifiedDiffLines`。
- mock 数据（`renderer/mock/`）加上新字段，浏览器里能看到全部状态。

## 能改

- 批 0：只有 `docs/design-docs/frontend/harness-v3-context-demo.html`。
- 批 2：`apps/desktop/src/renderer/` 下上面列出的组件、mock 和测试；`apps/desktop/src/main/plugins/plugin-bundles.ts`、`main/` 下上下文面板服务；`fixed-renderer-skills.ts`。

## 不做

- `apps/web`（没有自进化页）。
- 后端数据的组装（D）。字段缺了报告给主会话。

## 验证

```sh
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm check:frontend-tokens && pnpm check:frontend-theme && pnpm check:renderer-bridge
```

改了 IPC 时加 `pnpm check:ipc-channels`。预期全部通过。另外交一组浏览器截图（mock 数据）：六处各一张，亮色和暗色各一套，放在 `tmp/v3-screens/`。
