## [2026-12-30 20:15] | Task: 支持复制 Space ID，补齐用户图片原件路径并修正脚本提示

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex CLI，macOS，隔离的 Electron 开发版

### 📥 User Query

> 左栏右键可归档 Space，复制时只要 Space ID。把按 ID 查历史会话的方法写进现有 Skill。排查处理多张附件时 Python 报错的原因，保持沙箱保护。

### 🛠 Changes Overview

- 桌面端复用菜单与归档确认框。复制原始 ID，归档其他空间时保持当前页面。官方 actspace-docs 说明如何按空间记录查协调者、成员及工具调用。
- Agent 请求保留视觉输入，为最近 10 个不同的用户图片引用追加经当前会话校验的原件路径。限制每次请求的额外查询次数。Chat、Plan 与工具图片不追加路径。
- 统一 Bash 提示、拒绝原因和官方脚本 Skill 的示例，使用运行时提供的绝对路径。保持原命令策略和 PowerShell 语法。

### 🧠 Design Intent (Why)

历史记录显示，脚本用图片 ID 猜错了原件位置，后续扩大查找范围又触发了沙箱保护。另一条命令照着提示使用变量，在 Python 启动前就被拒绝。让模型直接获得可读位置和正确的调用方式，避免猜测目录，不更改存储结构。

### 验证

- 通过。gpt-6.1-sol 在隔离 Electron 中右键非当前空间，确认页面不切换。粘贴后对照空间记录确认剪贴板只有目标 ID。
- 通过。Playwright 在真实 Electron 中检查归档目标、取消、确认、当前空间保持选中，以及 Shift+F10 和 Esc 后的焦点。浏览器 mock 检查亮暗主题、窄窗和菜单可访问性。
- 通过。四个生成的 PNG 经过 Host 上传与会话绑定、Agent 请求组装、内置 Python 读图和 ZIP 校验。跨会话解析被拒绝。
- 通过。桌面端测试 4463 项通过，4 项预期失败，7 项跳过。相关包及 Host 定向测试共 528 项通过。类型、主题、桥接、lint、高频读写和规模检查通过。

### Unverified & Leftovers（未验证与遗留）

- 未覆盖。Computer Use 连接中断，归档和键盘交互由 Electron 自动化补验。图片实验模拟模型请求，直接运行内置 Python，没有用真实模型在沙箱内重跑，也未在 Windows 实机验证。
- 失败。全量可访问性检查中，480 像素宽长会话的亮暗主题各有 20 个代码块不能键盘聚焦。在未修改的基线上复现相同结果，已登记技术债。工作区已有的测试文件删除还导致两处文档引用缺失，在保留该文件的独立副本中叠加本次改动后文档检查通过。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/SpaceSidebarSection.tsx`
- `apps/desktop/src/renderer/components/space/dialogs/ArchiveSpaceDialog.tsx`
- `packages/skill/official-skills/skills/actspace-docs/references/locate.md`
- `packages/context/context-engine/src/conversion.ts`
- `packages/core/agent-loop/src/loop.ts`
- `packages/context/prompt/src/core-contributors.ts`
- `packages/shell/tool-shell/src/command-rules.ts`
