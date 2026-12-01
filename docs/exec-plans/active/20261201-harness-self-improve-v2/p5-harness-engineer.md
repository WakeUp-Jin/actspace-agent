# P5 Harness 工程师（分工计划，Opus）

设计：[V2-01](../../../design-docs/自进化的方案设计/V2-01-Harness工程师-被动自进化.md) 第 4、6、7 节，[V2-03](../../../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md) 第 4、6 节。

本包依赖前面几个包的产物：
- P0：契约，以及 `packages/harness-evolution/harness-engineer/` 的骨架。
- P1：统计读取服务和查询工具。
- P2：`PluginEdits` 的决定入口和状态订阅。
- P3：创建带标记的会话、补生成 transcript、会话清单。
- P4：`harness.evaluation`。

开工前先读这几个包交回的报告（主会话会附在任务说明里）。

## 做什么

都在 `packages/harness-evolution/harness-engineer/` 里：

1. **调度**，是一个全局插件：
   - 按设置定时运行，默认每天 03:00。
   - 错过的定时，等下次启动、Harness 空闲（`isIdleForReconfigure`）时补跑一次，只补一次。
   - 手动运行，停止。同一时间只有一次运行。
   - 运行状态记在 `state.json`，重启后能恢复：运行到一半时应用退出，这次运行记为失败，原因写"应用退出"。
   - 定时器照 `packages/harness-evolution/harness-stats/src/stats.ts` 第 63 行的写法（`setInterval` 加 `unref`）。
2. **一次运行**：
   - 建工作目录 `runs/<运行编号>/`，让每个输入源写好各自的概览。
   - 用 P3 的参数创建带标记的主会话，权限是完全访问，提交第一条任务。走 `AgentApplication.createMainSession` 和 `submitTask`，和命令行的一次性运行是同一条路。
   - 等到会话空闲，就算运行结束。
3. **输入源接口**（V2-01 第 7 节开头）：名字和一句说明、生成概览、读取方式（工具名或路径）。已有的三个输入源都用这个接口登记：
   - 历史会话：先补生成 transcript，再生成会话清单，概览里写会话数、新会话数和清单路径。
   - Harness 指标：概览里写近 7 天和近 30 天的关键数字，深入读用 P1 的查询工具。
   - 改进历史：`harness_inspect` 的 `history`，以及已过期的修改和它们的原因。
4. **提示词插件**，会话级：
   - 只在带标记的会话里注册一段系统提示词，做法照 `packages/side-chat/side-chat/src/plugin.ts`：监听会话创建，看会话头，然后用 `registerMainSession`。
   - 提示词写清楚这些事：
     - 它的职责：改进当前的 Harness。
     - 产出只有三种：修改插件、新写插件、停用插件。
     - 每个修改要单独提交，并且必须填一句原因和依据，依据里尽量带上会话 id。
     - 先读改进历史，被拒绝过的不要再提。
     - 读不完的会话，派子 Agent 分头读。
     - 已过期的修改，要么改好重新提交，要么放弃。
     - 评估变差被退回时怎么处理。
     - 不出题。
   - 提示词的正文放在包里的一个独立文件里，方便以后由 Harness 工程师自己改。
5. **`harness.evolution` 服务**：实现 P0 定义的全部方法（V2-03 第 4 节）。
   - 修改的列表、详情、决定、重试、放弃，转给 P2 的 `PluginEdits`。
   - 历史用 P2 提供的方法。
   - 设置用 P0 的读写函数，改了定时的设置要马上生效。
   - 环境检查转给 P4 的 `checkEnvironment`。
   - `subscribe` 把 P2 的状态订阅和本包的运行状态合在一起推送出去。
6. **被批准的候选成为新基线**：P4 报告里有对应的方法，在生效成功之后调用。如果需要在 P2 的流程里加一个钩子，写进报告，由主会话安排。

## 能改

- `packages/harness-evolution/harness-engineer/` 整个目录
- `packages/core/runtime/src/plugin-catalog.ts` 里本包那一项。本批只有你能改这个文件。

不能改：其他包。缺的接口写进报告。

## 不做

- 界面（P6）。
- 远程 Host。
- 控制成本：不加预算，不加筛选，读全部。

## 验证

```sh
pnpm --filter @actspace/harness-engineer test
pnpm typecheck
```

预期全部通过。测试用假时钟和假的会话启动，覆盖这些情况：
- 到点运行。
- 错过的定时只补跑一次。
- 正在运行时再点「立即运行」被拒绝。
- 停止。
- 运行中重启后，这次运行记为失败。
- 只有带标记的会话才加提示词。
- 三个输入源都写出了概览。
- 服务的每个方法都正确转给了 P2、P4。

最后在本机用 `--mock` 模型跑一次完整的运行，证明从启动到结束这条路是通的：会话建出来、带着标记、工作目录里有概览、会话列表里看不到它。
