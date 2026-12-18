# Harness engineer

Harness 工程师和「Harness 自进化」页背后的 Host 服务：按设置定时启动 Harness 工程师（一个带标记的主会话）、给它准备输入和提示词，并把修改的列表、决定、历史、设置、评估环境的状态和连接合成 `harness.evolution` 服务。设计见 `docs/design-docs/自进化的方案设计/` 的 V2-01、V2-03、V4-02、V4-03。

## 做什么

- 提供全局服务 `harness.evolution`：`overview(filter?)`（带 `{agentId}` 时待审核数、处理中数、常驻用量和覆盖提醒都取这个 Agent；通过 `PluginEdits.inspectContextTexts` 按需读取，未加载的 Agent 也能查询。取不到视图时省略用量和提醒）、`listEdits`、`getEdit`、`decide`、`retry`、`history`、`runNow`、`stop`、`lastRunSession`、`getSettings`、`setSettings`、`checkEnvironment`、`installHarbor`、`connectEvaluationProvider`、`disconnectEvaluationProvider`、`subscribe`。接口和全部入参、返回类型在 `@actspace/shared` 的 `harness-evolution.ts`；本包的 `./types` 只建服务键。
  - 修改的列表、详情、决定、重试、历史，转给 `agent.runtime` 的 `pluginEdits()`（`plugin-manager` 的 `PluginEdits`）。服务启动时调用它一次，这样重启前处于「评估中」的修改会重新拉起评估。
  - `checkEnvironment`、`installHarbor`、`connectEvaluationProvider`、`disconnectEvaluationProvider` 都转给 `harness.evaluation`；没有这个服务时，状态里 `harbor.state` 是 `unavailable`，另外三个方法返回 `unavailable`。第一次连上某一家时把评估环境设成它，断开选中的那一家时改回本机。
  - Host 从设置服务读取自进化设置，调度与评估共用同一份。配置与版本一起提交后才重排时间并发通知。重启时用已发布的时间核对调度文件。独立运行且未接入 Host 的组合使用 `@actspace/harness-repo`。
- 提供 `harness.input-sources`：输入源的登记表。每个输入源有 id、名称、说明、读法（`access`）和 `overview(ctx)`，一次运行开始时每个源写一份概览。内置三个：
  - `sessions`：补生成会话的 transcript，写 `sessions-inventory.jsonl`，概览里有会话数和上次运行以来的新会话数；
  - `metrics`：近 7 天、近 30 天的 Harness 指标和提示（读统计读取服务，统计还在补数据时等一会儿）；
  - `history`：最近 40 条改进历史和仍在处理的修改（含需要更新的）。每条历史带上线提交号或归档引用，普通会话和工程师发起的修改都按结果列出拒绝理由或放弃原因。
  - 以后新增输入源就是注册一项，不改调度和提示词。
  - 名册里的两个外部引擎 Agent（`agt_claude-code`、`agt_codex`）不是 ActSpace 的循环在跑，被动自进化跳过它们的会话，Harness 工程师的目标列表里也不列它们。
- 提示词在独立的插件 `actspace.harness-engineer-prompt`（`./prompt-plugin`），只给带 `harnessEngineer` 标记的会话加系统提示词（`harness-engineer/v1`），可以单独修改。正文在 `src/engineer-prompt.ts`。

## 一次运行

1. 触发：定时到点、应用没开时错过的补一次（只补一次，等没有对话在运行时才开始）、或页面上的「立即运行」。一次只跑一个，已有运行时「立即运行」被拒绝。
2. 在 `<dataRoot>/harness/evolution/runs/<编号>/` 写每个输入源的概览（`<源 id>.md`）和总的 `overview.md`；某个源失败，错误写进它自己的概览，不影响别的源。
3. 建一个带标记的 Agent 会话（工作目录就是这个运行目录，完全访问权限，标题「Harness 工程师 <时间>」），提交第一条任务，等它结束。会话默认不出现在会话列表里。
4. 结束后在 `state.json` 记结果：完成、失败（带原因）、或被「停止」。应用在运行中退出的，下次启动记为失败，原因「应用退出」。Windows 在进程内按状态文件串行读写，外部程序短暂占用时只重试临时文件的最终替换。

调度器用一个不阻塞退出的定时器（默认每 30 秒检查一次），`tick()` 公开，测试里手动调用。

## 状态文件

`<dataRoot>/harness/evolution/state.json`：`lastRun`（编号、触发方式、起止时间、会话 id、结果和错误）、`nextRunAt`、`missedSchedule`。读不出来时按空状态处理。

## 入口与测试

- `src/plugin.ts`（服务）、`src/prompt-plugin.ts`（提示词）、`src/service.ts`（调度和运行）、`src/sources.ts`（输入源）、`src/state.ts`（状态文件）、`src/types.ts`（服务键）。
- 测试在 `src/test/`：`pnpm --filter @actspace/harness-engineer test`。

## Host 协议

全局插件登记 `harnessEvolution` 方法并发布变更。默认实例 `agt_main` 归入 `main` 报告，不再为它另跑一轮。
