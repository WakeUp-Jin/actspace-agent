# D2 按 Agent 自进化（分工计划，Opus，批 3）

设计：[V1-02](../../../design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md) 第 3、5、6、8.1、8.3 节（Q1、Q3）。调查：research/r7（全篇，第 4 节 19 个改动点、第 5 节共享包检查的做法）、r1 第 2 节 C、r4 第 C 节。

## 做什么

自进化只改发起它的那个 Agent。底座永远是官方的样子。

1. **仓库按 Agent 分**：`harness/repo` 仍是一个 git 仓库，多一层 `agents/<agentId>/{harness.yml, context/}`；`bundles/` 是公共池。`read.ts`、`context-review.ts`、`composition.ts` 认得 `agents/<id>/context/`，把它当这个 Agent 的最后一个包（r7 第 4 节第 1–3 条）。
2. **修改记录带 Agent**：`EditRecord` 加 `agentId`，以及普通会话长出新 Agent 时预留的 Agent id。修改名按 Agent 分命名空间，不再全局撞名（第 4、5 条）。
3. **修改按会话归属决定改谁**（第 6 条）：`plugin_edit_*` 从会话的 `ownerAgentId` 找目标 Agent；协调 Agent 的会话直接返回「协调 Agent 第一版不自进化」；底座会话按第 7 条走。
4. **批准状态按 Agent**（第 7、8 条）：`approved.json` 拆成每个 Agent 一份（approved、lastGood、pending、trying、crashed、notices）；`readApprovedState`、`currentHarnessCommit` 加 agentId。A2 的 `selectionFor(harnessId)` 端口在这里接上：Agent 的 harness 按它的已批准状态走 pending → approved → last-good → 内置，起不来只挡它自己并把原因带回会话（第 11 条）。
5. **Harness 控制和修改流程的接口带 Agent**（第 9、10、12、14 条）：`PluginEditsHarness` 的方法加 agentId；`plugin-edits-host.ts` 的评估基线按 Agent；`#prepare`、`#touchedSinceApproved`、审阅的基线换成这个 Agent 的已批准提交；`harness_inspect` 的查询按调用方的 Agent。修改流程的全局锁保持。
6. **共享包检查**（r7 第 5 节）：提交检查里，被改动的已有 `bundles/<包>/` 如果还被别的 Agent 的 `harness.yml` 启用，就拒绝，错误写明「复制成新包、改成用新包」。新写「复制整个包并改名、把本 Agent 的启用改成新包」。合并时在锁内再查一次。
7. **普通会话长出 Agent**（A26、Q3、r7 难点 5）：底座会话里的修改预留一个 Agent id；批准时才创建局部 Worker Agent（经 D1 的名册，scope 是这条会话），并写 `session/agent-set` 把会话归给它；拒绝或放弃就清掉预留。第一次换 harness 只能下一轮生效，不走 `applyInPlace`。
8. **Harness 工程师按 Agent**（第 15 条、Q3）：每次运行按 Agent 逐个处理，状态按 Agent 存；会话输入源按 `ownerAgentId` 过滤；普通会话的历史照样用，得出的改进走第 7 条（批准时给新 Agent 起名，直接进名册：调 D1 的 create 建全局 Agent）。评估目录按 `agents/<agentId>/` 分（第 18 条）。按 S 的建议：`harness-engineer/src/sources.ts` 不一刀切排除 Space 会话，按 `ownerAgentId` 读目标 Agent 的全部记录，只排除工程师自己的会话；`harness-evaluation/src/replay-session.ts` 的通用回放 V1 先排除 Space 会话（Worker 依赖派活和协调上下文），在 V1-02 记下以后再开专用回放入口。
9. **自进化页的后端数据带 Agent**（第 16、17 条）：`util/shared/src/harness-evolution.ts` 的类型加 agentId，列表和历史能按 Agent 筛，批准时能带新 Agent 的名字。审批卡的 review 里写明改的是哪个 Agent。只改共享类型和主进程服务层，界面在前端计划做。
10. **升级迁移**（Q1、第 19 条）：启动时如果根 `harness.yml` 和已批准状态里有用户的自进化成果，就搬成一个全局 Worker Agent「我的 Agent」：建 `agent.json`、`agents/<id>/harness.yml`、拆出它的批准状态；底座回到官方的样子。只做一次，留标记；中途失败下次重来，不留半成品。
11. **设置页「自写插件包」开关**（第 13 条）：开关改成作用于「我的 Agent」；「停用所有自定义插件」保持全局。
12. **批 1 留下的两件**：`agent-runtime-plugin.ts` 里重启后的通知改成 `await service.wakePendingSessions(ids)`（C 提供，带 Agent 模型的 `prepare` 由 E 的接线给，没有就不传）；统计 `observeMount` 在同一个 `harnessId@revision` 卸载后再装回时不重复写清单行。
13. **B 留下的注意点**：`harness-repo` 做组合时保留 `context-texts` 配置里的 `harnessId`，以及 B 新加的四个 harness 行（`session-checkpoint-policy`、`todo-projection`、`side-chat`、`harness-engineer-prompt`）和目录的 `instances` 字段。
14. **批 2 接线留下的一件**：
   - 投影贡献者集合封存后拒绝新 id：按 Agent 装 harness 时，新 harness 带来的投影 id 如果是新的，要么在第一个活会话之前注册，要么让封存规则允许「只读历史之外」的新 id 追加（读模型缓存靠 `stateVersions` 判失效）。选一种并加测试：Agent 的 harness 带一个新投影插件时，底座和别的 Agent 的会话不受影响。
15. **同步设计文档**：V1-02 第 9 节按实际改动更新。

## 能改的文件

- `packages/harness-evolution/**`（harness-repo、plugin-manager、harness-control、harness-engineer、harness-evaluation 等；`selection-store.ts` 只在需要时改）。
- `packages/composition/boot/**`（approved-state、harness-commit、launch、launcher、restart、refresh）。
- `packages/core/runtime/src/harness/agent-runtime-plugin.ts`、`plugin-edits-host.ts`、`agent-host-port.ts`、`packages/core/runtime/src/startup/launch.ts`。
- `packages/util/shared/src/harness-evolution.ts`、`apps/desktop/src/main/harness-evolution/**`、`apps/desktop/src/main/plugins/plugins-ipc.ts`（只改第 11 条）。
- `packages/space/roster/**` 只在需要加方法时改，改了写进报告（D1 已完成）。
- `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md`。
- 上面这些的测试。

不能改：`packages/space/space/**`、`packages/space/tool-space/**`、`packages/core/agent-service/**`（E 同批）。

## 不做

- 协调 Agent 的自进化；Worker Agent 合并。
- 界面。

## 验证

```sh
pnpm --filter @actspace/harness-repo test
pnpm --filter @actspace/plugin-manager test
pnpm --filter @actspace/harness-control test
pnpm --filter @actspace/harness-engineer test
pnpm --filter @actspace/boot test
pnpm --filter @actspace/runtime test
pnpm check:package-cutover
```

要新加的测试：
- Agent X 的会话改了一个只有 X 用的包：只有 X 的下一轮看到变化，Y 和底座不变。
- X 想改 X、Y 都启用的包：提交被拒，错误写明复制做法；照做后通过。
- 两个 Agent 各有同名修改，互不干扰。
- 底座会话的一次修改被批准：长出一个局部 Agent，会话归给它，下一轮用新 harness；拒绝时什么都不建。
- 工程师按 Agent 读会话；普通会话历史得出的提议批准后名册里多一个全局 Agent。
- 迁移：有旧成果时生成「我的 Agent」，底座回到内置；再启动不重复迁移；没有旧成果时不建。
- 某个 Agent 的 pending 版本起不来：回退到它的 last-good，别的 Agent 不受影响。
