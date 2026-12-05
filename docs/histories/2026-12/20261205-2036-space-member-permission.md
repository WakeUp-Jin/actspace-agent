## [2026-12-05 20:36] | Task: Space 统一成员权限与审批托盘

### 🤖 Execution Context

- **Agent ID**: `space-permission`
- **Base Model**: `Claude Opus 5.5`（编排；Q1 后端由 Sonnet 子智能体做，Q2 桌面端由 Opus 做）
- **Runtime**: `Claude Code`；验收 Codex（GPT-6.1）

### 📥 User Query

> 协调 Agent 建的成员权限默认是「自动」，要频繁审批，想放开只能一个个进成员会话改。简单一点：Space 有统一权限，新成员默认替我审批；审批托盘加一个红色按钮，把发来审批的那一个成员切成完全放开。除非用户手动调回默认，否则尽量放开。托盘选一行截断（甲），点完不出确认行。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/space`、`@actspace/tool-runtime`、桌面端主进程和渲染层、Space 与权限设计文档。

**Key Actions:**

- **后端**（7ce042c0）：`SpaceRecord.memberPermission`，新建写 `auto-review`；协调 Agent 和每个成员建会话后立即 `setPermissionMode`，失败按建会话失败回滚；`update({ memberPermission })` 批量改所有会话，单个失败只记日志；Host 启动对缺字段的活跃 Space 升级一次（全部成功才写字段），取消归档时补做；主进程 patch 白名单只收三个合法值。
- **桌面端**（9c046c2b）：Space 设置「基本」加「成员权限」分段控件（替我审批 / 完全权限 / 自动），乐观更新加回滚；审批托盘改成一行截断、有原因时多一行，不再内部滚动；加红色「完全权限」：先 once 允许，再把这条审批所属会话切到 `full-access`，切换失败红字「已允许这一次，切换完全权限没有成功」。
- **工具运行时**（1a6df773）：执行前查权限模式时，只有模式变严才报 `PERMISSION_STATE_CHANGED`；放宽时已放行的调用照常执行。否则「完全权限」刚允许的那条会失败（Codex 验收 B3 发现）。

### 🧠 Design Intent (Why)

Space 建会话走 `createMainSession`，不读「新会话默认权限」，成员一律从「自动」起步。一个 Space 一个权限最简单；红按钮只管发来审批的那一个成员，不改 Space 权限。权限名字沿用输入区菜单。迁移不在读文件时补默认值，缺字段就是「还没升级」的标记，重做安全（相同模式直接返回）。

### 验证

- `@actspace/space` 74 测试（含 12 条成员权限）、`@actspace/tool-runtime` 109 测试、桌面端测试和 typecheck、token / 高频路径检查通过；合入 main 后本地 `scripts/ci.sh` 和 PR #140 CI 全绿。
- Codex 实机验收 B1–B7：B3 失败已修，其余通过（B6 用改动前的数据快照验升级和「再启动不重复」）；B3 由 Codex 原生 Computer Use 复验通过（两条命令分别出 72、80，只有该成员变完全权限）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：B3「同一成员同时挂两条审批，点完后另一条自己消失」造不出来：Runtime 对同一成员的审批是串行的，第二条要等第一条决定后才问。用户还没亲手在 Electron 里看托盘和设置行。
- **遗留**：无。

### 📁 Files Modified

- `packages/util/shared/src/space/space.ts`
- `packages/space/space/src/{ports,plugin,service}.ts`、`src/test/helpers.ts`、`src/test/member-permission.test.ts`、`README.md`
- `packages/core/tool-runtime/src/prepared-execution.ts`、`src/test/runtime.test.ts`
- `apps/desktop/src/main/ipc/guards.ts`、`apps/desktop/src/main/space/space-ipc.ts` 及测试
- `apps/desktop/src/renderer/components/space/settings/BasicSection.tsx`
- `apps/desktop/src/renderer/components/space/dock/ApprovalTray.tsx`、`use-approval-queue.ts`
- `apps/desktop/src/renderer/mock/`（`mock-db`、`handlers`、`space-store`、`space-handlers`、`space-fixture`）及相关测试
- `docs/design-docs/多智能体协作/front-space-成员权限与审批托盘.md`、`space-approval-tray-demo.html`、`front-space-V1-界面规范.md`
- `docs/design-docs/execution-safety/agent-tool-permission-model.md`
