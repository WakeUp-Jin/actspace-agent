# 渠道挪到全局设置

> 状态：2026-12-05 立项，编排模式，分支 `feat/channels-settings`（原地）。第 0 步（53e065b3）、A（aae262a1）、B（04e9d470）已完成并提交。下一步：C 文档进行中，同时跑 CI；之后 Codex 实机验收。

## 目标

按 [Space V1-07 渠道](../../../design-docs/多智能体协作/agent-space-V1-07-渠道.md) 实现：飞书、邮件、GitHub 改在「设置 › 渠道」里接入一次，选默认 Space，并可以按群 / 按仓库指定送到别的 Space；后端用托管订阅分流，保证一条消息只进一个 Space；Space 的订阅页只管定时和 Webhook。视觉以 [channels-settings-demo.html](../../../design-docs/多智能体协作/channels-settings-demo.html) 为准。

设计文档就是需求，本计划不复述，只写分工、边界和验证。

## 必读

所有执行者：`AGENTS.md`、`docs/REPO_COLLAB_GUIDE.md`、设计文档 V1-07 全文、`docs/ORCHESTRATION_GUIDE.md`。
后端另读：V1-06 订阅（第 4–11 节）、`packages/README.md`、`docs/coding-standards/perf-memory-conventions.md`。
前端另读：`docs/design-docs/frontend/front-新功能开发清单.md`、`front-视觉token规范.md`、`front-文案与状态表达规范.md`、`front-组件与交互模式规范.md`、界面规范第 1、11、16 节、demo。

## 不做

V1-07 第 11 节那几项：多 Space 同时收同一条消息、邮件按发件人分、渠道总开关、群人数和头像、托管订阅单独开关。另外：不改定时、Webhook 的表单和行为；不改事件流水、去重、回复的流程；不改 `secrets.json` 的键名；手机端（`apps/web`）没有订阅界面，不动。

## 批次

| 批 | 包 | 执行者 | 写法 | 依赖 |
| --- | --- | --- | --- | --- |
| 0 | 共享约定 | 主会话 | — | — |
| 1 | A 后端 | Opus 子智能体 | 分工计划 | 0 |
| 1 | B 桌面端 | Opus 子智能体 | 分工计划 | 0（用 mock 开发，不等 A） |
| 2 | C 文档 | Sonnet 子智能体 | 步骤计划，见 [c-docs.md](c-docs.md) | A、B |
| 3 | 验收 | 主会话跑 CI，Codex 实机验收 | 清单见 [acceptance.md](acceptance.md) | A、B、C |

同一批里 A、B 改的文件不重叠。第 0 步的文件在第 1 批里**谁都不改**；真要改契约，停下来报告主会话，由主会话改完再通知两边。

## 第 0 步：共享约定（主会话）

能改：`packages/util/shared/src/space/subscription.ts`、`packages/util/shared/src/desktop-bridge/contract.ts`、`packages/util/shared/src/runtime-v2/fixed-renderer.ts`（频道名常量），以及 shared 里因此需要导出的 index。

内容按 V1-07 第 4.1、4.2、6.1、6.2 节：
- `SourceAccount` 加 `spaceId?`、`routes`、`filter`、`replyAllowed`；渠道的输入类型 `ChannelInput`（`name?`，`spaceId` 必填）、读回类型 `ChannelView`（含 `status: ChannelStatus`，状态取值 `connected | connecting | error | idle | space-archived`，带 `reason?`）。
- `SubscriptionRecord.managedBy?: string`。
- `SourceField.advanced?`、`SourceDefinition.channel?`、`SourceDefinition.accountPresets?`、`SourcePlugin.routeTargets?`、`RouteTarget = { key; label }`。
- `SubscriptionService`：`listAccounts` / `saveAccount` / `deleteAccount` 换成 `listChannels` / `saveChannel` / `deleteChannel`，新增 `routeTargets(kind, input)`；入参允许不带密钥、带 `id` 时用存着的密钥。
- 桥接 `contract.subscriptions` 同步改名并加 `routeTargets`。

完成标准：`pnpm --filter @actspace/shared build` 通过。下游编译报错是预期的，留给 A、B 修。

## 包 A 后端（Opus，分工计划）

**做什么**：订阅模块实现渠道（保存、删除、列出、状态汇总、`routeTargets` 转发），实现托管订阅的同步和分流（V1-07 第 4.3、5 节），处理 `forgetSpace` 清理、启动时对齐、旧数据一次性迁移（第 9 节），让 Space 的 `create` / `update` / `delete` 拒绝渠道类来源和托管订阅，让 `propose` 拒绝渠道类。三个来源各自的改动见第 6.1、6.3 节。协调 Agent 的说明和提示文字见第 8 节。新增的用户可见文字登记在各包的 `texts.ts` 里。

**能改**：`packages/im/**`（不含 dist）、`packages/space/tool-space/**`，以及这些包的 README。

**要有的测试**（放在各包现有的 `src/test/` 下）：
- 同步：只设默认 Space → 一条托管订阅；加一个群指定到 Space B → 默认那条带 `excludeChats`，B 那条带 `chats`；去掉指定 → B 那条被删；指定的 Space 和默认相同 → 等于没指定。
- GitHub 按仓库分：全部仓库都被指定走 → 默认 Space 那条不建。
- 一条飞书群消息只落进一个 Space 的 `events.jsonl`（被指定的群进 B，没指定的群和私聊进默认 Space）。
- `forgetSpace(默认 Space)` → 渠道 `spaceId` 清空、状态为 `idle`；`forgetSpace(被指定的 Space)` → 对应的 routes 项删掉。
- 启动对齐：手动删掉一条托管订阅后重启服务 → 自动补回。
- 迁移：旧的渠道类订阅和渠道类待处理提议被删掉，账号保留、状态为 `idle`；第二次启动不重复迁移。
- 拒绝：Space 的 `create` 建飞书订阅、`update` 改托管订阅、`propose` 提议飞书，都报带中文原因的错误。
- 飞书：`excludeChats` 命中就过滤；`routeTargets` 分页拼接，没权限时返回 V1-07 第 6.3 节的错误文字；`test` 返回带应用名的文字。
- 邮件：`accountPresets` 覆盖 V1-07 第 6.1 节列的后缀。

**验证**：`pnpm --filter @actspace/subscription --filter @actspace/im-feishu --filter @actspace/im-email --filter @actspace/im-github --filter @actspace/tool-space test`，以及这些包的 `typecheck`，全部通过；`pnpm check:packages`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests` 通过。同步只在保存、删除、启动时做，事件进来的路径上不加读文件。

## 包 B 桌面端（Opus，分工计划）

**做什么**：主进程把渠道接口接到订阅服务，并补好入参守卫；渲染层 api 改名。`settings/source-accounts/` 改成渠道列表页和接入 / 编辑页（V1-07 第 7.1、7.2 节，照 demo）。设置导航「来源账号」改名为「渠道」，换图标，位置不变。Space 订阅页分成「定时与 Webhook」和「接到这里的渠道」两组，选来源只剩定时和 Webhook，订阅表单去掉账号字段和 `AccountField`（第 7.3 节）。外部事件卡片点托管订阅时跳到全局设置里对应渠道的编辑页（第 7.4 节），Space 里的「去设置」也跳到那里，需要给设置页加一个「打开某个渠道」的入口参数。mock 和测试同步更新。

**能改**：`apps/desktop/src/main/space/`、`apps/desktop/src/main/ipc/guards.ts`、`apps/desktop/src/renderer/**`。

**要有的测试**（renderer 用现有的 vitest 测试，放在 `renderer/test/`）：
- 渠道页：没接入时显示三行「接入」；已接入的行显示「送到 X · 另有 N 个群单独指定」和状态标签。
- 接入页：默认只显示必填字段、「消息送到」和收起的高级设置；检查连接成功后高级设置自动展开并列出群；没填凭据时「保存」置灰并有红字；邮件填 `@qq.com` 后服务器自动预填，手动改过的不被覆盖；名字空着时占位是自动名字。
- Space 订阅页：两组分开显示，托管订阅只读、有「去设置」；「新建」只有定时和 Webhook。
- 守卫：`saveChannel` 缺 `spaceId`、`routes` 不是对象，都被拒绝。

**验证**：`pnpm --filter @actspace/desktop typecheck`、`pnpm --filter @actspace/desktop test`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme`、`pnpm check:ipc-channels`、`pnpm check:renderer-bridge` 全部通过；交付前按 `front-新功能开发清单.md` 第 1 节自检，用 mock 在浏览器里截浅色、深色各一张图（渠道列表、飞书接入页展开高级设置、Space 订阅页），放在 `tmp/channels-settings/`。

## 包 C 文档（Sonnet，步骤计划）

见 [c-docs.md](c-docs.md)。

## 验收

A、B、C 都做完后，主会话跑 `./scripts/ci.sh`，必须全绿；再按 [acceptance.md](acceptance.md) 交给 Codex 在开发版 Electron 里验收。发现 bug 一个一个修，一个 bug 一个 commit。真飞书收发由用户手动测。

## 失败和回退

- 某个包的测试修不过：执行者停下来报告，不许跳过测试，也不许改断言迁就实现。
- 契约不够用：报告主会话，不要自己改第 0 步的文件。
- 整体回退：分支没合并之前直接丢掉分支；迁移只删验收留下的数据，是用户确认过的（V1-07 第 9 节）。

## 进度记录

- 2026-12-05：设计已确认，计划已写，分支已建。
- 2026-12-05：第 0 步共享约定完成并提交 53e065b3（shared build 通过；`check:ipc-channels` 报 4 个渠道频道未注册，留给 B）。A、B 已派出。
- 2026-12-05：A 完成（5 个包测试和 typecheck、check:packages/hot-path-reads/scale-tests 全过），提交 aae262a1；B 完成（desktop typecheck、3756 个用例、前端和 IPC 检查全过，mock 截图在 tmp/channels-settings/），提交 04e9d470；manifest 描述改为「管理渠道」并重新生成文档，提交 0a6f9c57。

## 决策记录

- 2026-12-05：A、B 并行，靠第 0 步类型衔接；B 先用 mock 开发，A、B 都做完后由主会话在 Electron 里接上真后端。
- 2026-12-05（A 实现时定）：`saveChannel` 按整张表单处理，`routes`、`filter` 不传就是清空，只有密钥不传表示保持原样；自动名字的 `nameFrom` 字段名匹配 `/id$/i` 时取前 8 位；默认 Space 的排除键是 `exclude` + 首字母大写的分流字段；迁移标记 `channelsMigrated: true` 写在全局 state.json，`schemaVersion` 不变。
