## [2026-12-13 19:16] | 替换服务器 Agent 固定头像

### 执行环境

Codex（GPT-6），本地工作区。

### 用户诉求

将所有服务器 Agent 的固定头像换成已确认的 Demo 蓝底深蓝猫咪，只换图。

### 改动与原因

保留 Demo 原始 SVG，导出为 128×128 PNG 并替换原文件，沿用现有头像映射。同步素材来源和头像规范，旧版 A4 原图仅作历史留存。

### 验证与遗留

已核对 SVG 文件类型和 PNG 尺寸，`pnpm check:docs` 和 `git diff --check` 均通过。未做 Electron 真机验收。

### 关键文件

- `docs/design-docs/多智能体协作/assets/demo/server-agent-cat.svg`
- `apps/desktop/src/renderer/assets/space/server-agent.png`
- `apps/desktop/src/renderer/assets/space/README.md`
- `docs/design-docs/多智能体协作/agent-space-服务器Agent.md`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
