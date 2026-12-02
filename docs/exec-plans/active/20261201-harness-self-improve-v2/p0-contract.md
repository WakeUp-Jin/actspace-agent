# P0 共用契约和新包骨架（分工计划，Opus）

后面每个包都按这里定的类型和接口写。这个包只写类型、常量、校验，以及新包的空壳，不写业务逻辑。

## 做什么

1. **被动修改的数据**（V2-03 第 5 节）
   - `packages/harness-evolution/harness-repo/src/contracts.ts` 的 `EditRecord`：
     - 加触发字段：主动，或被动加运行编号。
     - 状态加「评估中」「待审核」「已批准排队」「已过期」。
     - 「生效失败」沿用 `restart-failed`，看能不能扩展到所有生效方式；不能就新增一个状态，并写进决策。
     - 加状态说明。
   - `packages/util/shared/src/runtime-v2/permission.ts` 的 `PluginEditReview`：加被动修改用的三项，都是可选字段：一句原因、依据列表（一句话，可带会话 id）、评估。`truncatePluginEditReview` 和 `pluginEditReviewProblem` 跟着改。
   - 评估结果类型：通过，带报告；变差，带报告；未评估，带原因和日志位置；评估不到。报告的字段按 V2-02 第 7 节。
2. **服务接口**
   - `harness.evolution`：V2-03 第 4 节表里的全部方法，以及每个方法的入参、返回值和变化事件。
   - `harness.evaluation`（新的，和旧的无关）：`evaluate(请求, signal)` 返回评估结果，`checkEnvironment()` 返回 Docker、Python、`harbor`、`DAYTONA_API_KEY` 各自有没有。请求里有当前版本和候选版本的选择文件及产物位置，以及修改名字。
   - 统计读取服务：服务 id 和方法签名照搬 `apps/desktop/src/main/runtime-v2/` 里 `UsageReadModelService` 现在对外的那几个（`getStatus`、`cancel`、activity 查询、harness stats 查询），类型复用 `packages/util/shared/src/harness-stats.ts` 和 `ipc/usage.ts` 里已有的。
   - 模型连接接口：拿到默认模型的 provider、api、base url、key，给评估传进容器用（V2-02 5.4）。
3. **自进化设置**：类型、默认值，以及读写 `<dataRoot>/harness/evolution/settings.json` 的函数（读不到就用默认值），放在 shared 里。P4 和 P5 都用它。
4. **目录**：`packages/util/shared/src/home-layout.ts` 的 `HOME_LAYOUT` 加上 `harness/evolution/` 和 V2-03 第 6 节的子路径；`pnpm check:home-layout` 要通过。
5. **会话标记**：`packages/session/session-journal/src/header.ts` 加一个和 `lineage` 并列的可选字段，标明这是 Harness 工程师的会话和运行编号，带校验和测试。老的日志没有这个字段，必须照样能读。
6. **统计的会话类型**：`packages/util/shared/src/harness-stats.ts` 的 `HarnessStatsSessionKind` 加一种，表示 Harness 工程师的会话。
7. **桌面桥接契约**：`packages/util/shared/src/desktop-bridge/contract.ts` 加 `harnessEvolution` 一组方法（对应 `harness.evolution`）和事件 `harnessEvolutionChanged`；channel 常量加在 `runtime-v2/fixed-renderer.ts`。`pnpm check:renderer-bridge`、`pnpm check:ipc-channels` 要通过。
8. **新包骨架**：建好 package.json、tsconfig、README、空的 `src/index.ts` 和 `src/plugin.ts`，在 `packages/core/runtime/src/plugin-catalog.ts` 登记，在 `packages/README.md` 和所属目录的 README 里加一行：
   - `packages/stats/stats-read-model/`（`@actspace/stats-read-model`）：P1 的统计读取插件。新建 `packages/stats/` 这个分类。
   - `packages/harness-evolution/harness-evaluation/`（`@actspace/harness-evaluation`）：P4 的新评估插件。
   - `packages/harness-evolution/harness-engineer/`（`@actspace/harness-engineer`）：P5 的调度、服务、输入源和提示词插件。
   - 做完运行一次 `pnpm install`。锁文件归本包管。

服务 id、类型名和文件位置由你定，只要放在 shared 或对应的契约文件里，后面的包能直接引用。定好之后，在报告里给一张表：名字、文件、用途。

## 能改

- `packages/util/shared/src/` 下：`runtime-v2/permission.ts`、`runtime-v2/fixed-renderer.ts`、`desktop-bridge/contract.ts`、`harness-stats.ts`、`home-layout.ts`，以及新建的契约文件和它们的测试。
- `packages/harness-evolution/harness-repo/src/contracts.ts`，以及因为它要改的类型守卫和测试。
- `packages/session/session-journal/src/header.ts` 和它的测试。
- 上面三个新包的目录、`packages/core/runtime/src/plugin-catalog.ts`、`packages/README.md`、`packages/harness-evolution/README.md`、`pnpm-lock.yaml`。
- 因为类型变了而编不过的地方，只做最小的改动让它编过（比如 switch 补一个分支、抛出"未实现"）。真正的行为留给后面的包。

## 不做

- 任何流程逻辑、调度、页面。
- 搬统计代码。

## 验证

```sh
pnpm typecheck
pnpm test
pnpm test:scripts
pnpm check:docs
pnpm check:desktop-build-graph   # 新包进了构建图；需要时运行生成命令，再检查一次
```

预期：全部通过。老的会话日志和修改记录用新代码读，结果不变（写一个读旧数据的测试）。
