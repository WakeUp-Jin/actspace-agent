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
- 补充会话恢复、非当前模型编辑、旧提问取消与重发、整行切换和 Chromium 键盘与布局回归，同步交互规范和发布记录。

### Design Intent

旧速度菜单只绑定当前模型；模型列表可以编辑其他行，因此按被编辑的模型编号保存选项，未选中时不向当前会话发送配置。允许编辑 Fast 不代表模型支持思考。

### Unverified & Leftovers（未验证与遗留）

- 用 renderer 测试和 Chromium mock 验证，未连接真实模型或在 Electron 中验证服务商速度与计费。主框手选与旧提问重发通过 mock Host 的实际配置调用验证。
- `test:a11y` 在 480px 长会话浅深场景各报告 20 个 Markdown 代码块无法键盘聚焦；撤下本次组件补丁重跑同样复现，未修改无关代码或基线。

### Files Modified

- `apps/desktop/src/renderer/components/composer/ModelPicker.tsx`、`model-options.ts`、`use-composer-model.ts`、`ComposerToolbar.tsx`、`SpeedMenu.tsx`（删除）
- `apps/desktop/src/renderer/components/ui/Switch.tsx`、`apps/desktop/src/renderer/components/space/session/SpaceDock.tsx`
- `apps/desktop/src/renderer/App.tsx`、`apps/desktop/src/renderer/components/conversation/TurnPromptEditor.tsx`、`apps/desktop/src/renderer/test/app-message-queue.test.tsx`
- `apps/desktop/scripts/test-control-bounds.mjs` 和 `apps/desktop/src/renderer/test/` 对应用例
