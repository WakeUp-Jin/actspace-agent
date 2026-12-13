## [2026-12-13 19:50] | Task: 设置页重整：媒体服务搬进「工具」，统一服务行

### 🤖 Execution Context

- **Agent ID**: Claude Code 主会话（前端）；后端工具开关修复见同日 `20261213-1933-tool-disable-runtime.md`
- **Base Model**: Claude Opus 5.5
- **Runtime**: Claude Code CLI

### 📥 User Query

> 设置页「能力和偏好」分类混乱，图片生成、语音播放不好找；demo 里「主按钮 + 开关」一行两个控件很别扭。选定乙方案：未配置只给「配置」，配好后换成 ⋯ 加开关。

### 🛠 Changes Overview

- 导航：能力组改为 模型、工具、搜索与网页读取、Agent 服务器、渠道；去掉只有一行跳转的「子 Agent」页（风险提示挪到「模型 › 用途 › 子智能体」行说明）。
- 「通用」页去掉媒体、语音两组；「工具」页新增首组「媒体」：图片生成、图片分析、语音播放、文档解析。
- 新增 `service-row.tsx`（`ServiceRowControl`、`ServiceDialog`、`DisconnectServiceButton`、`ServiceKeyField`）：未配置只有「配置 / 连接」，已配置 ⋯（新增 IconButton `strong` 变体，平时和正文一样深）加开关；首次配置自动开启；「断开服务」两步。
- 图片生成弹窗标题改「图片生成」、断开两步、`onSaved(firstTime)` 让工具页首次配置时打开开关；语音改成 `SpeechService.tsx` 的服务行 + 弹窗（没有总开关，朗读仍由会话里的英语辅助学习决定）；「扩展 › 插件」的「语音配置」跳到工具页并打开弹窗。
- 搜索通道改用同一种服务行：去掉行内 Key 编辑器和「管理」文字菜单，「连接」和 ⋯ 打开同一个 Key 弹窗。
- 图片分析的 ⋯ 用 `onNavigate("model", { focus: "purpose:vision" })` 跳到「模型」并高亮「看图」行（`ModelsPage` / `PurposesSection` 新增 focus）。
- 设置页规范第 1、3、6、7 节更新，新增第 8 节「服务行」，第 17 节加验收项。

### 🧠 Design Intent (Why)

一行只该有一个主控件：没配置时开关没有意义，配置是一次性动作不该占最显眼的位置。服务配置统一走小弹窗，和搜索通道共用一套写法，减少同一页里三种交互并存。调研时发现工具开关写的 `tools.disabledTools` 运行时没有消费者，开关是假的，所以后端同轮修复。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：类型检查、相关 renderer 测试（见本轮结果）。
- **未验证**：Electron 下的真实外观、真实图片生成 Key / MiniMax Key 的保存与断开、从「扩展 › 插件」跳转。
- **遗留**：选型 demo 在 `tmp/settings-preview/`（未入库），Electron 验收后删除。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/{service-row.tsx,SpeechService.tsx,SettingsNav.tsx,SettingsPage.tsx,SearchSettings.tsx}`
- `apps/desktop/src/renderer/components/settings/sections/{ToolsSection.tsx,shared.ts}`；删除 `MediaDefaultsSection.tsx`、`SubagentSection.tsx`、`SpeechSettingsSection.tsx`
- `apps/desktop/src/renderer/components/settings/dialogs/ImageGenerationSettingsDialog.tsx`、`models/{ModelsPage,PurposesSection,model-view}.ts(x)`
- `apps/desktop/src/renderer/components/WorkbenchLayout.tsx`、`styles/base.css`
- `docs/design-docs/frontend/front-设置页规范.md`
