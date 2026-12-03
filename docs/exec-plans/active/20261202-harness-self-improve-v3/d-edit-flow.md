# D 修改流程（分工计划，Codex xhigh，批 1）

设计：[V3-03](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md) 第 1、2、3、5.2（改进历史部分）、6、7.1、7.2、8 节；[V3-02](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 第 5、8.3 节。调查：**research/q1 全文**、q6、q7。依赖：A。

## 做什么

1. **纯上下文包走通。** 照 research/q1 第二节的第 0–12 步。要点：
   - 组合里为带 `context/` 的启用包生成一个 `replace-config`，目标 `context-files`，配置 `{ bundles: [{ name, artifactId }] }`，顺序同 `harness.yml`；没有包带 `context/` 时不生成，组合和现在完全一样。op id 用保留前缀，`operationBundle` 对它返回 `undefined`。
   - `previewBundles` 并上带 `context/` 的包，检查、构建、`selection.bundles` 都带上它。
   - `context/` 整个排除在插件代码的检查和构建之外，原样复制进产物。
   - 检查阶段的占位产物不能让 `context-files` 每次都报配置变化（`settleArtifactChanges`）。纯上下文改动 → 空闲后；只改工具插件 → 仍是下一步。
   - 启动加载、`#editRequest`、`findCulprit`、升级重建的 `remapArtifacts`、评估写候选 selection（`plugin-edits-host.ts`）都认得纯上下文包。
2. **提交检查。** V3-03 第 2 节的表和提醒，放在检查这一步。数据从运行中的登记表取（A 接好的惰性取值，research/q6）。新写的工具按 V3-03 第 2 节的特殊规则：工具名在这次的插件清单里就算存在，只能追加。
3. **审阅内容。** 上下文改动一组（条目、方式、默认文本、最终文本、diff、常驻长度变化）；改动种类（V3-03 第 6 节，由改动的文件推断）；`summarize` 给上下文改动写一句（"追加文本 `tool/read_file/description`"）。
4. **提交信息。** 「依据」「评估」两个可选字段，排在「变更」之后；合并和归档时，在删审阅文件之前读出来写进去（三个调用点一次覆盖，research/q7 第 1 条）；旧提交照样能解析。主动修改也保存 `reason`、`evidence`，没带时写"用户要求"加目的，「评估」写"未评估：主动修改，用户当场验证"。「变更」写到文本条目。
5. **`harness_inspect` 的 `context` 查询。** V3-03 第 7.1 节。概览里加一行。
6. **`plugin_edit_submit` 的 `replay`。** 入参（最多 3 个会话 id，只有被动修改用）一直传到评估服务的入参（A 加的字段）。`plugin_edit_start` 的说明加一句"只改文本时在 `context/` 下写文件"。
7. **改进历史和自进化页的数据。** `history` 和 `evolutionHistory` 带上改动种类、依据、评估；`toEvolutionDetail` 带上上下文改动和回放结果；`EvolutionOverview` 带常驻用量和提醒。历史提交的改动种类从它的 diff 算。
8. **插件修改的文本（research/q4 的 11a、11b、11c）。** 照 C 的做法登记成 `message/plugin-edit/*`。重启通知只记种类和变量，投递进会话时再取文本。`修改名：` 那一行审批卡要靠它匹配，登记的模板里要保留，并在条目说明里写明。
9. **Harness 工程师的输入源（`harness-engineer/src/sources.ts`）。** 改进历史的概览加改动种类、依据、评估；历史会话清单加模型一列；新增「上下文现状」输入源（常驻用量和上限、被改过的条目、有提醒的覆盖），数据从登记表取。设计见 V3-03 第 5.2 节。
10. **会话记录加提交 id。** run start 的 `harness` 加提交 id（`agent-service` 的 `run-manager.ts`、`task-ledger.ts`、`task-events.ts` 的校验）。合并完成到批准记录更新之间启动的 run，要记成新的提交（research/q7 第 6 条）。

## 新写的句子

提交检查的报错、`context` 查询的输出、`plugin_edit_start` 说明里新加的那句、新输入源的标题和说明，都是给模型看的。写一个信息完整的草稿（V3-03 第 2 节要求的内容都要有），在报告里逐条列出位置，批 2 由 F 统一改措辞。

## 能改

- `packages/harness-evolution/{plugin-manager,harness-repo,harness-control}/src/`
- `packages/core/runtime/src/harness/`：`plugin-edits-host.ts`、`evolution-approval.ts`、`evolution-history.ts` 等 harness 目录下除 A 已改的接线以外的部分
- `packages/composition/boot/src/`（`harness-mount.ts`、`approved-state.ts`、`launcher.ts` 等需要认得纯上下文包的地方）
- `packages/core/agent-service/src/`（run 记录）
- `packages/harness-evolution/harness-engineer/src/sources.ts` 及新的输入源文件（不改 `engineer-prompt.ts`、`service.ts`、`prompt-plugin.ts`）
- 以上的测试

## 不做

- 登记表本身和引擎（B）。测试里用假的登记表。
- 回放本身（E）。测试里用假的评估服务。
- 界面（G）。

## 验证

```sh
pnpm --filter @actspace/plugin-manager test
pnpm --filter @actspace/harness-repo test
pnpm --filter @actspace/harness-control test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/boot test
pnpm --filter @actspace/agent-service test
pnpm --filter @actspace/harness-engineer test
```

预期全部通过。新测试每条一个用例：
- 纯上下文包：提交 → 检查 → 构建出产物 → 空闲后生效 → 合并；重启后加载；停用后配置里没有它。
- 只改工具插件的修改仍然是「下一步」（回归）。
- 包和工具插件代码在同一次修改里：两种检查都做，时机取较慢的。
- 每一条检查规则各一个不通过的用例，错误信息里有 V3-03 第 2 节要求的内容。
- 新写的工具：追加通过，覆盖不通过。
- 合并后的提交信息有「依据」「评估」；归档也有；没有这两项的旧提交能解析。
- 主动修改没带 `reason` 时的写法。
- 重启通知在登记表有覆盖时用覆盖后的文本。
- run 记录带提交 id。
- 新输入源在有覆盖、有提醒、没有任何上下文文件三种情况下的输出。
