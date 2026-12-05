# Space 成员权限与审批托盘

> 状态：2026-12-05 立项，编排模式（设计规范 → 本计划 → 实现 → 验收）。
> 分支 `fix/space-workdir-hover`，worktree `../actspace-agent-space-hover`，接在消息流收敛后面。

## 目标

按 [Space 成员权限与审批托盘](../../design-docs/多智能体协作/front-space-成员权限与审批托盘.md) 实现：

- Space 有统一的成员权限，新建时默认「替我审批」，建会话时套用，改了所有成员一起改，已有 Space 升级一次。
- 审批托盘改成一行截断（demo「甲」），加红色「完全权限」，只放开发来审批的那一个成员。

## 必读

- `AGENTS.md`、`docs/REPO_COLLAB_GUIDE.md`
- 设计规范（上面链接）；托盘对照 [space-approval-tray-demo.html](../../design-docs/多智能体协作/space-approval-tray-demo.html) 的「甲」
- 后端包另读：`packages/space/space/README.md`
- 前端包另读：`docs/design-docs/frontend/front-新功能开发清单.md`、`front-视觉token规范.md`、`front-组件与交互模式规范.md`

## 已查清的事实（2026-12-05 调查，执行者可直接用）

- Space 记录是 `packages/util/shared/src/space/space.ts` 的 `SpaceRecord`，存 `<dataRoot>/spaces/<id>/space.json`。`freezeSpace` 用 `...input` 展开，新增的可选字段原样保留，不用升 `schemaVersion`。
- 会话都由 `packages/space/space/src/plugin.ts` 里 `SpaceRuntimePort.create`（调 `createMainSession`）建，调用方是 `service.ts` 的新建 Space（协调 Agent）和 `#createWorker`（初始成员、`addMember`、`tool-space` 的建成员）。`createMainSession` 没有权限参数；仓库先例是建完再调 `application.updateSessionPermissionMode`（`harness-engineer/src/service.ts:262`、`fixed-renderer-ipc.ts:180`）。插件里 `AgentApplication` 已经有这个方法。
- `updateSessionPermissionMode`：会话在跑也能切；模式相同就直接返回；会话被 hold（已归档 Space）时抛 `SESSION_BUSY`。
- 切模式时，挂着的审批会被作废（`permission/decided`，原因 `permission-mode-changed`）并重新判断。所以同一成员排着的其他审批会自己消失。
- `SpaceManager.update()` 里写的是 `const { coordinatorModel, workDir, ...fields } = patch`，`memberPermission` 必须单独拆出来，否则会被直接写进记录，不会批量改会话。`workDir` 的批量改会话写法可以照抄。
- 桌面端 patch 白名单：`apps/desktop/src/main/ipc/guards.ts`（约 368 行）、`apps/desktop/src/main/space/space-ipc.ts` 的 `spacePatch()`。
- 托盘的 `ApprovalItem`（`dock/use-approval-queue.ts`）已经带 `sessionId`。改会话权限的渲染进程 API 是 `sessionsApi.setPermissionMode({ sessionId, mode })`。权限名字用 `PermissionModeControl.tsx` 的 `permissionModeLabel`。
- Web 端没有 Space 托盘，不受影响。

## 工作包

| 包 | 内容 | 能改的范围 | 依赖 | 执行者 | 理由 |
| --- | --- | --- | --- | --- | --- |
| Q1 | 后端：字段、建会话套用、批量改、升级 | `packages/util/shared/src/space/`、`packages/util/shared/src/ipc/space.ts`、`packages/space/space/`（含测试、README）、`apps/desktop/src/main/ipc/guards.ts`、`apps/desktop/src/main/space/space-ipc.ts`（含测试） | — | Sonnet | 契约写得清、测试能判对错；Codex 后台启动被权限拦，用户回来前不用 |
| Q2 | 桌面端：设置行、托盘甲 + 红按钮 | `apps/desktop/src/renderer/`（Space 设置 `settings/BasicSection.tsx`、`dock/ApprovalTray.tsx`、`dock/use-approval-queue.ts`、`session/SpaceDock.tsx`、mock、测试） | Q1 的类型 | Opus | 界面，对 demo 的还原度要求高 |
| Q3 | 验收 | 不改源码；报告写 `tmp/acceptance/space-permission/` | Q1、Q2 | Sonnet（Codex 等用户放行） | — |

批次：Q1 → Q2 → Q3 → 修复（一个问题一个 commit）→ 和消息流收敛一起推送、开 PR。

### Q1 契约

1. `SpaceRecord` 加 `readonly memberPermission?: PermissionMode`（`@actspace/shared/runtime-v2` 的类型），注释写「缺字段表示还没升级过，见设计规范 3.4」。`SpacePatch` 加同名可选字段；`SpaceCreateInput` 不加。Space 详情和视图里，界面读得到它的地方都要带上（让设置页拿到当前值）。
2. `SpaceRuntimePort` 加 `setPermissionMode(sessionId, mode): Promise<void>`，在 `plugin.ts` 里实现为 `application.updateSessionPermissionMode`。`test/helpers.ts` 的 mock 同步补上，并记录调用。
3. 新建 Space：记录写 `memberPermission: "auto-review"`。协调 Agent 和每个 worker 会话建完立刻 `setPermissionMode(…, record.memberPermission ?? "auto-review")`，放在现有回滚 try 里面，失败按建会话失败处理。`addMember` 同样处理。`default` 也照调，相同模式时它会直接返回。
4. `update()` 拆出 `memberPermission`：先写记录，再对这个 Space 当前所有成员会话和协调 Agent 会话逐个 `setPermissionMode`。单个失败用现有 `onError`（或同类日志）记一下就跳过，不抛。已归档 Space 照现有规则拒绝。
5. 升级：在 `#recover` 里，对 `state === "active"` 且 `memberPermission === undefined` 的 Space，把所有会话切到 `auto-review`；全部成功才写 `memberPermission: "auto-review"` 并 `#save`，有失败这次不写。`restore`（取消归档）在会话可用后做同样检查。不要在 `loadSpaces` / `freezeSpace` 里补默认值。
6. 桌面主进程：`guards.ts` 和 `spacePatch()` 白名单加 `memberPermission`，只接受三个合法值。
7. 测试（`packages/space/space/src/test/`）：
   - 新建 Space 的协调 Agent 和成员都被设成 `auto-review`；`addMember` 套用当前 `memberPermission`。
   - `update({ memberPermission })` 改所有会话；单个会话失败不影响其余，也不让保存失败。
   - 升级：缺字段的活跃 Space 启动后所有会话被切换并写入字段；有失败时不写；再次启动不重复切换；已归档 Space 不动，取回时补做。
   - 主进程白名单测试补一条。
8. 验证：`pnpm --filter @actspace/space test`、`typecheck`；`pnpm --filter @actspace/shared typecheck`；`pnpm build:deps`；`pnpm --filter @actspace/desktop typecheck` 和相关 main 测试；`pnpm check:docs`。改到的包 README 同步。

### Q2 要点（分工计划，细节执行者读代码判断）

- **设置行**：`settings/BasicSection.tsx` 在「协调 Agent 的模型」下面加「成员权限」，三个选项「替我审批」「完全权限」「自动」，文案用 `permissionModeLabel`，控件参照同页的下拉或分段控件。选中即保存，乐观更新加失败回滚，照 `changeModel` 的写法。小字按设计规范 3.3，不加确认框。旧 Space 缺字段时显示「替我审批」（升级还没跑完时也这样显示）。
- **托盘**：按设计规范 4.1 改成甲。原因行用现有 `getApprovalReasonNotes` 的结果，拼成一行截断；去掉 `max-h-20 overflow-y-auto`。对象 `title` 放全文。
- **红按钮**：用现有 `Button` 加 danger 样式，悬停提示按 4.2。`use-approval-queue.ts` 加一个动作：先 `submitApprovalDecision(once)`，成功后 `sessionsApi.setPermissionMode({ sessionId: item.sessionId, mode: "full-access" })`。失败文案按 4.2。不弹确认框，不出确认行。
- 窄宽度下按钮整排换行，和现在一样。深色主题对比度要够。
- mock：`?mock=space` 的审批数据要能看到一行、带原因的两行、三条排队，以及点红按钮后的效果（mock 里切权限后，该成员的其他审批从队列消失）。
- 测试：托盘一行或两行的结构、截断、红按钮的调用顺序（先批后切、只用这条的 sessionId）和两种失败文案、设置行保存和回滚。
- 验证：`pnpm --filter @actspace/desktop test`、`pnpm typecheck`、`pnpm check:frontend-tokens`、`pnpm check:hot-path-reads`。浏览器 `?mock=space` 截图，浅色和深色、宽和窄，和 demo「甲」对照，放 `tmp/space-permission/`。

### Q3 验收清单

隔离环境照 `docs/exec-plans/active/20261204-weekly-acceptance/00-setup.md`，`ACTSPACE_HOME` 等指向 `tmp/acceptance/space-permission/` 下的新目录。已知：seed 脚本只写 models 子树，会让 Host 启动失败，删掉 settings.json 用默认值，保留 secrets.json。

| 编号 | 操作 | 预期 |
| --- | --- | --- |
| B1 | 新建 Space，让协调 Agent 建两个成员 | 协调 Agent 和成员输入区的权限都是「替我审批」；Space 设置「基本」里「成员权限」是「替我审批」 |
| B2 | 让成员跑一条自动审查不放行的命令（如删目录、动工作区外的文件） | 托盘一行（有原因时两行），不滚动；按钮有红色「完全权限」 |
| B3 | 点「完全权限」 | 这一条被允许；该成员输入区变成「完全权限」，其他成员不变；该成员排着的其他审批消失；没有确认框、没有确认行 |
| B4 | 设置里把「成员权限」改成「自动」 | 所有成员和协调 Agent 都变成「自动」，包括 B3 里放开的那个 |
| B5 | 改回「替我审批」后加一个新成员 | 新成员是「替我审批」 |
| B6 | 用旧版本数据（没有 `memberPermission` 的 Space，成员是「自动」）启动 | 启动后成员都是「替我审批」，`space.json` 写上了字段；再启动不重复 |
| B7 | 窄窗口、深色主题看托盘 | 按钮换行靠右，红按钮看得清，没有溢出 |

报告 `tmp/acceptance/space-permission/report.md`：逐项通过 / 失败 / 未覆盖，单列「UI 待用户审」。

## 风险与回退

- 升级把用户原来特意设成「自动」的成员改成「替我审批」：这是用户拍板的，设计规范 3.4 写明；想收紧可以在设置里改回。
- 批量切换时某个会话正在等审批：挂着的审批会作废并重新判断，这是预期。
- 每个包一个 commit，出问题按 commit 回退；升级逻辑出问题时，回退 Q1 即可，已写入的字段无害。

## 进度记录

- 2026-12-05：设计规范、demo（甲）、本计划写完（9adfee7d）。
- 2026-12-05：Q1 完成（7ce042c0，space 包 74 测试、主进程白名单测试过）。Q2 完成（桌面端 3769 测试、typecheck / token / 高频路径 / lint 过，mock 截图在 `tmp/space-permission/`）；红按钮沿用现有 danger 变体，设计规范措辞同步。下一步：Codex 验收 A + B 两组。
- 2026-12-05：Codex 实机验收（报告 `tmp/acceptance/codex/report.md`）：16 过、2 失败、A11 未覆盖。B3 失败：托盘「完全权限」先允许再切权限，刚允许的调用在执行前查模式时报 `PERMISSION_STATE_CHANGED`，已修（1a6df773：只有模式变严才作废已放行的调用）。A8 失败见消息流收敛计划（7d24bb38）。B3「同成员两条同时挂着」子条件实机没造出来：Runtime 对同一成员的审批是串行的，第二条要等第一条决定后才问。
- 2026-12-05：Codex 原生 Computer Use 定向复验 A8、B3 均通过（`tmp/acceptance/codex/recheck-report.md`）；合入 origin/main（渠道 PR #139，旧 ExternalCard 的渠道跳转搬进 ExternalInputRow），本地 `scripts/ci.sh` 与桌面端 3814 测试通过。

## 决策记录

- 2026-12-05 用户：
  - Space 有统一权限，新成员默认替我审批，改了所有成员一起改，已有 Space 升级。
  - 托盘选甲，红按钮只放开发来审批的那一个成员，不弹确认框，点完不出确认行。
  - 协调 Agent 也算在 Space 统一权限里，单独改过的成员在 Space 层面再改时一律跟着改。
- 2026-12-05：权限名字沿用现有菜单的「自动 / 替我审批 / 完全权限」，不用讨论时临时说的「默认 / 自动审查 / 完全放开」。红按钮先批后切，让这一次记成人工允许。
