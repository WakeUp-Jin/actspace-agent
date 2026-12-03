# A2 多套 harness（分工计划，Opus，批 1）

设计：[V1-02](../../../design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md) 第 4 节。调查：research/r1（全篇）、r2（全篇）、r7 第 4 节第 9、10、11 条。README 小决定第 3、4 条。

## 做什么

让运行时能同时装几套 harness，每一轮按会话归属用对的那一套。底座（`main`）的行为不变。

1. **Harness 控制按 id 管理**（`harness-control/src/service.ts`）：
   - 新增按 id 装上（`ensure(harnessId)`）和卸掉（`unload(harnessId)`）。`HarnessGenerations` 补一个让 current 退役的方法（r2 第 6 条：现在 `discard` 对 current 直接抛错）。
   - 装哪一份由一个端口决定：`selectionFor(harnessId)` 返回这一套的启动选择。底座照旧走现在的已批准状态；别的 id 的来源由 D2 接（D2 之前，测试里用假的端口）。
   - 空闲卸载：`onIdle` 改成按 id 的 Map；某套 harness 没有使用者满 10 分钟就卸掉；底座不卸。
   - 拦截按 id：`#blocked` 从 `"*"` 改成按 id。某套起不来只挡它自己，错误写明是哪个 harness、哪一步失败（小决定第 4 条）。
   - `running()`、`users()`、`inspect()`、`applyInPlace()` 都接受 id，不传时是 `main`（保持现有调用方不变）。
   - 装新一套的 0.22 秒不能挡住别的 harness 的 acquire（r2 第 6 条的串行闸门）：按 id 分闸门，或把装载移出闸门。
2. **每一轮按会话归属取 harness**（`core/runtime/src/harness/managed-runs.ts`）：
   - 三处 `"main"`（r1 第 2 节 A）改成按会话的 `ownerAgentId` 解析：有值就 `ensure` 并用它，没有就用 `main`。
   - 子智能体沿父会话的租约（r1 第 3 条），不改。
   - `ownerAgentId` 的字段名按 README 共同契约第 2 条；S 和本包同批做，这一步放最后，S 交了字段再接。
3. **其余写死 `main` 的调用方**（r1 第 4 条）：`browserAvailable`、`reportSandboxStatus`、CLI 的 inspect 保持 `main`，代码里写一行注释说明为什么。`plugin-edits-host.ts` 的基线和 `PluginEditsHarness` 接口留给 D2。
4. **新 harness 挂上后的统计观察**（`observeMount`）按 id 已经支持，确认多套时不串。

写法照现有代码：按 id 的生成管理照 `HarnessGenerations` 现有的 `#current` Map；空闲回调照现有的 `onIdle`。

## 能改的文件

- `packages/harness-evolution/harness-control/src/**`（`selection-store.ts` 除外，归 A1）。
- `packages/composition/boot/src/harness-generations.ts` 及其测试。
- `packages/core/runtime/src/harness/managed-runs.ts`、`packages/core/runtime/src/harness/agent-runtime-plugin.ts`（只改构造 Harness 控制和第 3 条的注释）、`packages/core/runtime/src/application.ts` 第 181 行附近的注释（不改逻辑；该文件其余部分归 S）。
- 上面这些文件的测试。

## 不做

- 每个 Agent 的已批准状态、启动回退（D2）。
- Host 侧条目、文本登记表（B）。

## 验证

```sh
pnpm --filter @actspace/harness-control test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/boot test
```

要新加的测试：
- 只有底座时，每一轮的 harness id、租约、代数和改动前一样（回归）。
- 两个 id 同时装上，各自的插件实例不同；一个卸掉不影响另一个的运行中的轮次。
- 一个 id 起不来，另一个 id 和 `main` 照常 acquire；错误信息带 harness id。
- 空闲 10 分钟卸掉（用假时钟）；有使用者时不卸；`main` 永不卸。
- 装新一套时，别的 id 的 acquire 不被挡住。
