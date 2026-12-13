## [2026-12-13 18:41] | 在协调页统一调整 Space 权限

### 执行环境

Codex（GPT-6），桌面端 Electron、Playwright 和 renderer mock。

### 用户诉求

按确认过的 demo，在协调页用小盾牌和灰色箭头调整整个 Space 的权限。菜单只留三项，「完全权限」标红并先确认。成员页仍可单独调整，保留设置页。

### 改动与原因

- 协调页从 Space 读取统一档位，和设置页共用 `updateSpace`。成员页继续读写当前会话，下一次切换统一档位时覆盖单独设置。
- 输入区复用权限菜单，用悬停提示、无障碍名称和确认文案区分作用范围。完全权限生效后盾牌变红，箭头保持灰色。
- 同步输入区与 Space 规范，按现有服务行为修正部分切换失败和旧 Space 缺字段的说明。未改权限服务、设置页或审批托盘。

### 验证与遗留

- Playwright 驱动隔离数据的 Electron，验证协调页三项菜单与颜色、确认框默认聚焦取消、Esc 取消、确认后与设置同步、单独修改 Codex 成员不影响统一档位、切换统一档位覆盖成员设置、归档后只读。renderer mock 检查浅色、深色及 480px 窄窗。
- 原生 Computer Use 连接超时。未连接真实远程成员，未发送模型请求。部分失败与旧 Space 的行为依据服务源码核对。

### 关键文件

- `apps/desktop/src/renderer/components/space/session/SpaceDock.tsx`
- `apps/desktop/src/renderer/components/workbench/PermissionModeControl.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/front-space-成员权限与审批托盘.md`
- `docs/design-docs/frontend/front-聊天输入框规范.md`
