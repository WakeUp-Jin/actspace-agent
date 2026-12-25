## [2026-12-25 11:03] | Task: 将 Fast 收进桌面模型选项

### Execution Context

- Agent ID：模型选择栏修复
- Base Model：宿主默认路由，具体型号和推理档位未核实
- Runtime：ActSpace

### User Query

> 按 Cursor 的单行开关呈现 Fast，移除模型旁的速度菜单和 Space 模型菜单的说明；强制思考时 Thinking 常亮且不可关闭。

### Changes Overview

- 工具栏不再持有独立速度菜单。模型选项按能力显示 Fast，费用提示仅在悬停时出现。现有覆盖优先，用户拨回模型默认值时清除覆盖。
- 强制 Thinking 使用只读 Switch，保持开启对比度，Tab 跳过，Effort 仍可选。Space 菜单首行是搜索，不改模型归属。
- App 集成用例复现旧提问重发成功后下一轮又带回主框旧速度。编辑器从同会话手选初始化，成功后同步仍未变化的主框手选，拒绝或取消不写回。
- 已保存 Fast 且主框未手选时，原来的先配置再重发会在拒绝时误写，成功时又可能被日志截断。受信本机重发改用可选 `rewind.configuration`，只传模型字段。重写保留原来的最后一条选择，新选择由受理快照与 `session/model-set` 同批提交。普通提交、远端和旧重发不改。
- 无默认模型时，Host 先校验本机编辑重发的模型，再把有效选择计入准入。旧选择缺失和已失效两例原先都误报 `NO_MODEL_CONFIGURED`，修复后通过，已删除归属和不可用引擎仍被拒绝。
- 补充会话恢复、非当前模型编辑、旧提问取消与重发、整行切换和 Chromium 键盘与布局回归，同步交互规范和发布记录。

### Design Intent

旧速度菜单只绑定当前模型；模型列表可以编辑其他行，因此按被编辑的模型编号保存选项，未选中时不向当前会话发送配置。允许编辑 Fast 不代表模型支持思考。

### Unverified & Leftovers（未验证与遗留）

- 用 renderer 测试和 Chromium mock 验证，未连接真实模型或在 Electron 中验证服务商速度与计费。App 侧用 mock Host 验证，Runtime 侧用真实 JSONL、测试 Run 工厂验证重发当轮、重开、下一轮、拒绝与重试。注入受理写入后、fsync 前的错误，确认没有启动新任务、磁盘保留原选择且释放占用；未模拟断电或截断回滚本身失败。原日志改写和新任务接纳仍是两个操作，后者失败不会自动撤销已完成的历史改写。
- `test:a11y` 在 480px 长会话浅深场景各报告 20 个 Markdown 代码块无法键盘聚焦；撤下本次组件补丁重跑同样复现，未修改无关代码或基线。

### Files Modified

- `apps/desktop/src/renderer/components/composer/ModelPicker.tsx`、`model-options.ts`、`use-composer-model.ts`、`ComposerToolbar.tsx`、`SpeedMenu.tsx`（删除）
- `apps/desktop/src/renderer/components/ui/Switch.tsx`、`apps/desktop/src/renderer/components/space/session/SpaceDock.tsx`
- `apps/desktop/src/renderer/App.tsx`、`apps/desktop/src/renderer/components/conversation/TurnPromptEditor.tsx`、`apps/desktop/src/renderer/test/app-message-queue.test.tsx`
- `apps/desktop/src/renderer/session/session-gateway.ts`、`packages/host/agent-host/src/plugins/tasks.ts`、`packages/core/agent-service/src/`、`packages/core/runtime/src/harness/managed-runs.ts`、`packages/util/shared/src/runtime-v2/tasks.ts`
- `apps/desktop/scripts/test-control-bounds.mjs` 和 `apps/desktop/src/renderer/test/` 对应用例
