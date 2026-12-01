## [2026-12-01 10:52] | Task: 生效路径合一

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话编排（编排模式）；A 探针与解耦、C 后端合一由 Codex 经 hc 执行，D 界面用 Opus 子智能体，B 删工具定义规则、E 文档、统一验证和本次收尾用 Sonnet 子智能体；实机验收和 B1 复验由 Codex 经 hc 做`
- **Base Model**: `claude-opus-5-5（主会话、D）、claude-sonnet-5-5（B、E、统一验证、收尾）、Codex（A、C、实机验收）`
- **Runtime**: `Claude Code CLI，macOS；验收为真实 Electron 开发版 + Playwright CDP`

### 📥 User Query

> 自写插件的修改有「原地替换」和「换一整份 Harness」两种生效方式，另有候选流、工具定义版本规则，运行中的条目表还存了几份。讨论后确认设计 16：Harness 插件的修改只留原地替换一种方式，按时机分三种；等空闲不挡新对话；加载失败到下一轮才知道，不自动唤醒；直接删工具定义版本规则；条目表的清理一起做。

### 🛠 Changes Overview

**Scope:** `@actspace/harness-control`、`@actspace/harness-repo`、`@actspace/plugin-manager`、`@actspace/harness-stats`、`@actspace/boot`、`@actspace/runtime`、`@actspace/tool-runtime`、`@actspace/agent-service`、`@actspace/session-journal`、`@actspace/shared`、`@actspace/client`、`@actspace/agent-cli`、`apps/desktop`、`apps/web`、设计文档和包 README

**Key Actions:**

- **只剩一种替换方式**：`EffectiveTiming` 改成 `next-step | idle | restart`；旧会话记录里的 `next-message` 解码时读成 `idle`。删掉 `applySwap`、运行中切换用的 `activate`、两份 Harness 并存和旧那份延后释放、候选流（`prepare`、`discard`、`recoverBuiltin`、`artifactUsage`）、授权类型和 `authorize` 选项、工具定义版本规则。失败阶段 `apply-in-place`、`apply-swap` 合成 `apply`。
- **空闲后替换**：`HarnessGenerations` 在 `main` 的使用者降到 0 时同步通知，替换在同一时刻排进 `HarnessControl` 的串行队列，进队列后再确认一次空闲。等待不在任何锁里，也不挡新对话。提交时已经空闲就当场换好。新增状态 `pending-idle` 和结果通知状态 `apply-failed`；`plugin_edit_discard` 能放弃正在等的修改。空闲时的收尾和启动器的 `finishPendingEdit` 共用一个函数，结果通知当场投进发起修改的会话。
- **失败换回**：空闲替换失败、合并失败时，都用原地替换换回内存里替换前的那份已批准版本。
- **条目表只留一份**：挂载交出当前条目表，`running()` 读它；`harness_inspect({query:"entries"})` 可打印完整条目表，`edits` 查询多了 `harnessUsers`。`selections.jsonl` 改成版本日志（`schemaVersion=2`，只写 id、版本号、执行摘要、来源、时间），旧文件第一次启动时转换；桌面端统计改读新格式。`actspace run` 只读 `approved.json` 已批准的那一级，不写「正在尝试」。
- **A：36 个 Harness 条目都能原地替换**：`plugin-roundtrip.test.ts` 每个条目复制、构建、原地替换后，再跑一轮并新建会话，工具、服务、事件序列都要和不替换时一样。首轮 30/36，剩下 6 个是状态归属问题，改成由 Host 持有：新增 `HostResourceOwner`（`tool-runtime/src/host-ports.ts`），fs-read 的读取缓存、`BashTaskRegistry` 与 scratch 目录、`ScratchOwners` 归 Host，Context 条目挂在会话日志上；插件卸载时只撤销自己的登记。`check:plugin-identity` 的 symbol 规则扩到 `owner[KEY]` 和 `lifetime.use(KEY, …)`。
- **两个缺陷**：`run-manager.ts` 里 `dispose` 抛错时也释放租约；原地替换成功后统计跟到新版本号并写新清单。
- **界面（D）**：审批卡一行文字按状态显示「已批准 · 空闲后生效」「已生效」「未生效 · 加载失败」；`packages/client/client` 不再丢 `kind: "plugin-edit"` 的通知，重启后打开历史会话卡片状态一致；设置页修改列表显示「等待空闲」和正在运行的数量，「立即重启」复用重启生效按钮。修改名改由后端在结果文本第一行写，Web 端 `EventRow` 补了通知文字。
- **B1 修复**：实机验收发现结果通知投进收件箱后，界面只认被 Agent 领取过的通知，用户不发消息卡片就停在「已批准 · 空闲后生效」。`projectChatEvents` 改成在 enqueue 时就投影 `plugin-edit` 通知，claim 时不重复；桌面端和 Web 的轮次划分把结果行放在轮尾；设置页在窗口回到前台时重新读。
- **文档**：设计 16 并回 11、13、14、15，只留「不做」一节；E 同步改了 `agent-plugin-runtime` 下 5 份写着两份 Harness 并存的文档、boot README 和 `actspace-docs` 参考，重新生成合约矩阵。

### 🧠 Design Intent (Why)

Harness 插件原来有两种生效方式：原地替换，和换一整份 Harness（两份并存、旧的延后释放、候选流、授权）。两套路径各有状态、各有失败分支，运行中的条目表也存了好几份，任何一处改动都要想两遍。收成一种：原地替换，只按时机分三档，没有别人依赖的工具插件下一步生效，其它 Harness 插件等空闲后换，Host 插件重启后换。

关键决定（取自计划决策记录）：

- 所有插件都能改。往返测试里哪个条目不过就修耦合（13 的 6.4），不加例外、也不把它从测试里拿掉。A 不全过 36/36，C 不开始。
- 等空闲不挡新对话，也不发生在 `HarnessControl.#gate` 或 `PluginEdits.#gate` 里，否则会和同步子智能体、界面短读取、`close()` 互相等死。
- 加载失败到下一轮才知道，不自动唤醒 Agent。
- 不保留旧路径做兜底、不加开关。旧数据只做设计里写明的兼容：`next-message` 读成 `idle`，旧 `selections.jsonl` 首次启动转换。
- 状态归 Host 所有：`BashTaskRegistry` 的进程和 scratch 目录跟 Host 的生命周期，插件卸载只撤销自己的登记，Host 关闭才杀进程、删 scratch。
- 启动时 `pending` 级别的 Harness 加载失败，整级退回 `approved`，不逐包跳过，避免把坏修改当成功合并。
- 结果通知当场投进发起修改的会话，界面当场更新（设计 14 的 2.6），只有 Agent 是下一轮才读到。

设计文档：[13](../../design-docs/自进化的方案设计/13-自写插件底座-仓库与插件包.md)、[14](../../design-docs/自进化的方案设计/14-自写插件底座-修改流程与生效.md)、[15](../../design-docs/自进化的方案设计/15-自写插件底座-工具与文档.md)、[16](../../design-docs/自进化的方案设计/16-自写插件底座-生效路径合一.md)（现在是一份短文，只留不做的事）。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：
  - 统一验证（Sonnet）：build、typecheck、lint、各包测试、`check:docs`、`check:packages` 通过，重新生成 actspace-docs 和合约矩阵前后一致。`test:scripts` 先有两处失败（CLI 按 id 取 `harness.control` 违反 `check:service-access`；恢复进程测试夹具还在调已删的 `prepare` / `activate`），退回修好后 260 个通过、1 个按原条件跳过。
  - 实机验收（Codex，开发版 Electron，真实 `plugin_edit_start` / `plugin_edit_submit`，批准靠点击真实卡片）P1–P11 共 11 项：首轮 7 项通过、4 项失败（P2、P4、P5、P6，共同原因 B1）。B1 修复后复验 P2、P4、P5、P6 全部通过，其中 P5 补测了强制结束后从 `launch:pending` 级启动的恢复。其余 7 项沿用首轮结果，没在修复后的构建上重跑。
- **未验证**：
  - 设置页一直停着不动时不会自己刷新：页面只在进入和窗口回到前台时重新读，用户一直停在设置页时，等待空闲的状态变化要等下一次读才看到（验收首轮 P3 观察到一次）。要做成主进程推送状态变化才能解决。已登记 `tech-debt-tracker.md`。复验也没专门验「停在插件页、窗口失焦再回前台」。
  - P9 没有覆盖旧的 `next-message` 历史卡：开发版里没有这种数据，P9 看的是旧 `next-step` 卡。`next-message` 读成 `idle` 只有单测覆盖（session-journal 的解码测试和审批卡测试）。
  - 打包版、Host 插件替换、性能、其它主题和窗口尺寸没验。
- **遗留**：
  - 开发版数据目录里留着验收时做的插件修改（自写插件、自动生成的提交），以及两个故障注入用的 editing worktree（`ep-p4-fail`、`ep-p4-rollback`，注入了错误）。没有清理，所有 pending 已清空。要清理时先确认。
  - 脚本测试里，磁盘耗尽那个用例按原来的条件跳过，这次没改它的跳过条件，也没验证它在满足条件的环境下能不能过。
  - 验收日志里重启收尾期间有 `Agent service is closed` 的 task-command 报错，没有导致界面恢复失败，没定位。

### 📁 Files Modified

- `packages/harness-evolution/harness-control/src/service.ts`
- `packages/harness-evolution/harness-control/src/selection-store.ts`
- `packages/harness-evolution/harness-repo/src/edits.ts`
- `packages/harness-evolution/harness-repo/src/composition.ts`
- `packages/harness-evolution/plugin-manager/src/edits.ts`
- `packages/harness-evolution/plugin-manager/src/tools.ts`
- `packages/harness-evolution/harness-stats/src/stats.ts`
- `packages/composition/boot/src/harness-generations.ts`
- `packages/composition/boot/src/harness-mount.ts`
- `packages/composition/boot/src/approved-state.ts`
- `packages/core/runtime/src/harness/plugin-roundtrip.test.ts`
- `packages/core/runtime/src/harness/plugin-edits-host.ts`
- `packages/core/tool-runtime/src/host-ports.ts`
- `packages/core/agent-service/src/run-manager.ts`
- `packages/session/session-journal/src/codec-registry.ts`
- `packages/util/shared/src/ipc/plugins.ts`
- `apps/cli/src/runtime-v2/host-adapter.ts`
- `apps/desktop/src/main/plugins/plugin-bundles.ts`
- `apps/desktop/src/renderer/components/messages/PluginEditApproval.tsx`
- `apps/desktop/src/renderer/components/extensions/plugin-bundles-model.ts`
- `apps/web/src/pages/session/blocks/EventRow.tsx`
- `docs/design-docs/自进化的方案设计/16-自写插件底座-生效路径合一.md`
- `docs/design-docs/自进化的方案设计/14-自写插件底座-修改流程与生效.md`
