# C 叫醒（分工计划，Codex xhigh，批 1）

设计：[V1-04](../../../design-docs/多智能体协作/agent-space-V1-04-消息.md) 第 4 节（四种情况，Q4、Q5 已定）。调查：research/r5（全篇，每一处都带了文件:行号）。README 小决定第 1、2、6 条。

## 做什么

给一条会话的信箱放来信后，下面四种情况都能叫醒它跑一轮。

1. **冷会话**：新增 `AgentService.wakeSession(sessionId, options)`。不在内存里的会话先打开（走现有的 `#manager()`：resume、reconcile、账本恢复），再叫醒。打开时要配好模型：`options` 里带一个准备函数（或服务构造时注入一个端口）`prepare(session)`，由调用方在叫醒前设模型（E 用名册接上；本包测试里用假的）。
2. **暂停**：`SessionRunManager.wake` 加 `resumePaused` 选项，复用 `task-ledger.ts` 已有的 `resumeWhenIdle`，一次提交「接收来信 + 解除暂停」。只有显式投递（`wakeSession` 带 `resumePaused: true`）用它；每轮结束后的自动 wake 不带。
3. **用户停止**：停止只停当前这一轮。用户停止的那一刻信箱里已有的来信不马上重跑（小决定第 1 条）；之后来的新信用第 2 条的路径叫醒，一并处理信箱里的全部来信。
4. **重启**：提供一个函数，给一组会话 id，逐个看信箱有没有没处理的来信，有就 `wakeSession`。本包只提供函数和测试；启动时对哪些会话调用由 E 决定（只扫未归档 Space 的成员）。
5. **连续失败计数**（小决定第 2 条，对所有会话生效）：`wakeSuspended` 从「一次失败就停」改成连续两次没跑完才停。按 `controller.signal.reason` 排除用户停止（`host-stop`、`host-shutdown`）；正常结束、用户发消息、解除暂停都清零。同步改 `background-wake.test.ts`。
6. **信箱有来信时不固定会话**（小决定第 6 条）：不加 pin，冷了就靠第 1 条打开。

写法照现有代码：打开会话照 `#manager()`；一次提交照 `resumeWhenIdle`。

## 能改的文件

- `packages/core/agent-service/src/**`（`service.ts`、`run-manager.ts`、`task-ledger.ts` 等，路径以 r5 为准）及其测试。
- `packages/core/agent-loop` 里只在必须时改（例如信箱 claim 的时机），改了在报告里说明。

不能改：`application.ts`、`session-controller.ts`（S）；`managed-runs.ts`、`agent-runtime-plugin.ts`（A2）。需要在这些文件里接线的，写进报告。

## 不做

- 投递来信本身、结果通知、重启时扫哪些会话（E）。
- 设模型的具体来源（E 接名册）。

## 验证

```sh
pnpm --filter @actspace/agent-service test
pnpm --filter @actspace/agent-loop test
pnpm --filter @actspace/runtime test
```

要新加的测试：
- 冷会话放一封来信后 `wakeSession`：会话被打开、`prepare` 被调用一次、跑完一轮、来信被读走。
- 暂停的会话 `wakeSession(..., { resumePaused: true })`：解除暂停并跑一轮；不带选项时不跑。
- 用户停止后：已在信箱的来信不触发重跑；新来一封后跑一轮，两封都被读到。
- 连续两次失败后不再自动叫醒；中间有一次正常结束就清零；用户停止不计数。
- 重启扫描函数：有来信的被叫醒，没有的不动。
