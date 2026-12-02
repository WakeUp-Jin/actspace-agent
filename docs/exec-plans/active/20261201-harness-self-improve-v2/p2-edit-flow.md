# P2 修改流程分两半（分工计划，Opus）

设计：[V2-01](../../../design-docs/自进化的方案设计/V2-01-Harness工程师-被动自进化.md) 第 8 节，[V2-02](../../../design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md) 第 4、8、9 节，[V2-03](../../../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md) 第 5 节。底座：[V1-03](../../../design-docs/自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)。

## 做什么

被动修改在审批处分成两半：前半段一路做到评估，再进入待审核；后半段等用户在自进化页做决定。主动修改的行为一点都不变。

1. **触发。** `plugin_edit_start` 时，看发起会话的会话头有没有 Harness 工程师标记（P0 加的字段），有就是被动修改，并记下运行编号。修改记录的「触发」字段、提交信息的"触发"都记成 `Harness 工程师`。
2. **提交时多填两项。** 被动修改的 `plugin_edit_submit` 必须填一句原因和依据，主动修改不用填。工具说明里写清楚。
3. **前半段。** 被动修改提交时依次做：同步、检查、构建，然后状态改为「评估中」并立刻返回，不占锁。
   - 评估作为后台任务运行：调用 `harness.evaluation` 服务。拿不到服务，或者 `checkEnvironment` 显示缺东西，就直接记成「未评估」并写上原因。
   - 后台任务的用法照 `packages/background-tasks/background-tasks/src/registry.ts`，只调用它的接口，不改它。
4. **评估结束以后。**
   - 通过、未评估、评估不到：审阅内容（加上评估结果）写进 `<名字>.review.json`，状态改为「待审核」。
   - 变差：状态退回「编辑中」，把评估报告投递给 Harness 工程师的会话。投递照插件修改结果现在的做法（`packages/core/runtime/src/harness/agent-runtime-plugin.ts` 第 177 行附近，`MainAgentInbox.enqueue`）。
5. **决定入口。** 在 `PluginEdits` 上加 `decide`、`retry`、`abandon`，不需要会话也能调用（照 `setBundleEnabled` 的做法）。
   - **批准**：
     - 重新同步、重新检查；`main` 变了就重新构建。
     - 冲突或检查不过：标为「已过期」，写上原因。
     - 都通过：进入等待位并生效。等待位上已有修改在等，就标为「已批准排队」，前一个生效后自动继续。
   - **拒绝**：复用 `discardEdit`，内容进 `refs/archive/`，理由写进提交信息，删除 worktree。
   - **重试**：用于生效失败，重新执行生效那一步。
   - **放弃**：用于已过期，和拒绝一样归档，但不写理由。
6. **等待位检查挪位置。** 现在提交一开始就检查等待位（`approved.json` 的 `pending`，在 `plugin-manager/src/edits.ts` 第 347 行附近写入），有修改在等就直接失败。被动修改的前半段不检查，挪到批准之后；主动修改保持原样。
7. **结果去向。** 被动修改的生效结果和失败原因记在修改记录上，不写回会话。
8. **状态变化要能被订阅。** 给 `PluginEdits` 加一个订阅：修改的状态一变就通知。P5 的 `harness.evolution` 服务靠它推送给页面。
9. **重启后状态还在。** 评估中的修改在应用重启后，重新发起评估。待审核、已批准排队、已过期、生效失败都要从磁盘恢复。
10. **历史取全部。** `harness_inspect` 的 `history` 现在只取 20 条（`plugin-manager/src/edits.ts` 第 140 行），改为全部；另外提供一个供 P5 调用的方法，返回历史页要的结构（V2-03 3.6）。

## 能改

- `packages/harness-evolution/plugin-manager/src/`
- `packages/harness-evolution/harness-repo/src/`，但不包括 `contracts.ts`（P0 的，要改就报告）
- `packages/core/runtime/src/harness/`：`evolution-approval.ts`、`agent-runtime-plugin.ts`、`plugin-edits-host.ts`
- `packages/composition/boot/src/approved-state.ts`
- 以上目录里的测试

## 不做

- 评估本身（P4）。测试里用假的 `harness.evaluation`。
- `harness.evolution` 服务和调度（P5）。
- 任何界面。

## 验证

```sh
pnpm --filter @actspace/plugin-manager test
pnpm --filter @actspace/harness-repo test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/boot test
```

预期全部通过。新增的测试至少覆盖这些情况，每条一个用例：
- 主动修改的整条流程不变（拿现有测试当回归）。
- 被动修改：评估通过 → 待审核 → 批准 → 生效 → 合并。
- 被动修改：评估变差 → 退回编辑中，报告投递到发起会话。
- 被动修改：没有评估服务 → 未评估 → 待审核。
- 批准时 `main` 已变、有冲突 → 已过期。
- 等待位被占时批准 → 已批准排队 → 前一个生效后自动继续。
- 拒绝 → `refs/archive/` 里有内容和理由，worktree 被删除。
- 应用重启：每种状态都能从磁盘恢复，评估中的重新发起评估。
- `history` 返回超过 20 条。

包名以各包的 `package.json` 为准。
