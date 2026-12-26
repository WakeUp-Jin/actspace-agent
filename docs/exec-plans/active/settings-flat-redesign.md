# 设置页扁平化重做

## 目标

设置中心换成 Claude Code / Cursor 那种安静的排法：分组不再是白底圆角卡片，而是一个小标签加几行用发丝线隔开的设置行；控件平时像文字，悬停或聚焦才出现底色和边框。模型页是重点：连接详情里的模型从卡片改成表格，自定义模型的上下文、价格在行下就地展开填写。

全部做完只交一个 PR，每个功能一个 commit。

## 范围

- 包含：`apps/desktop/src/renderer/components/settings/` 下的所有设置页，以及它们依赖的 `ui/Select` 安静态；对应的前端规范和测试。
- 不包含：设置导航（`SettingsNav`）的结构、设置以外的页面、后端和 IPC 契约。模型目录的完整列表接口不在这次范围内，见「决策记录」。

## 背景

- 相关文档：[设置页规范](../../design-docs/frontend/front-设置页规范.md)、[组件与交互模式规范](../../design-docs/frontend/front-组件与交互模式规范.md)、[视觉 token 规范](../../design-docs/frontend/front-视觉token规范.md)、[前端验收](../../FRONTEND_VERIFICATION.md)。
- 相关代码路径：`settings/SettingsPrimitives.tsx`（基础件）、`settings/models/`（模型页）、`settings/hosts/`、`settings/evolution/`、`settings/sections/`。
- 已知约束：颜色、字号、圆角只用语义 token；间距走 4px 档位；不新增原生 `<button>`；视觉基线 `settings` 场景会变，只能在 Linux x64 上重新生成（用 CI 的 `visual-diff` 产物）。

## 风险

- 风险：`SettingGroup` 一改，所有页面同时变平；还没单独处理的页面在 PR 中途会有卡片和平铺混用。
- 缓解方式：阶段 1 的基础件 commit 里顺手把其他页面依赖卡片内边距的地方对齐，保证不错位；各页面自己的卡片结构留到对应的 commit。

## 工作包

步骤计划，单人按顺序做，每个包一个 commit。

| 包 | 做什么 | 能改的目录 | 依赖 | 验证命令 |
|---|---|---|---|---|
| A | 基础件：分组、设置行、安静的下拉和输入框、分段、步进器、窄屏规则 | `settings/SettingsPrimitives.tsx`、`ui/Select.tsx`、其他页面的内边距 | 无 | `settings-primitives`、`settings-page` 测试 |
| B | 模型首页：默认模型 + 连接列表 | `settings/models/` | A | `model-settings` 测试 |
| C | 连接详情：连接表单、模型表格就地展开、添加模型、删除 | `settings/models/` | A | `model-settings`、`model-view` 测试 |
| D | 添加连接：选服务商、填 Key | `settings/models/` | A | `model-settings` 测试 |
| E | 规范和历史记录 | `docs/` | A–D | `pnpm check:docs` |
| F | 工具、搜索与网页读取 | `settings/sections/ToolsSection.tsx`、`settings/SearchSettings.tsx` | A | 对应测试 |
| G | Agent 服务器：角色标记、模型编辑区、添加流程、命令块改成跟随主题的浅灰块 | `settings/hosts/` | A | `host-settings-hands`、`host-model-editor` 测试 |
| H | 自进化：三张环境卡片改成单选行 | `settings/evolution/` | A | `evolution-settings` 测试 |
| I | 其余页面：外观、渠道、归档、资源占用、更新、统计 | `settings/sections/`、`settings/channels/`、`settings/resources/` | A | 对应测试 |

阶段 1 是 A–E，阶段 2 是 F–I。

## 验证方式

- 命令：`pnpm --filter @actspace/desktop typecheck`、按范围跑 vitest、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme`、`pnpm check:renderer-bridge`、`pnpm check:current-docs`、`pnpm lint`、`pnpm --filter @actspace/desktop test:a11y`。
- 手工检查：浏览器 mock 场景（`?mock=empty` 等）在浅色、深色、480px 三种情况下截图对照草图。
- 观测检查：CI 的视觉回归只应在 `settings` 场景有差异，确认后更新基线。

## 进度记录

- [x] 方向、草图和风险页面（Agent 服务器、自进化）确认。
- [x] A 基础件。
- [x] B 模型首页。
- [x] C 连接详情。
- [x] D 添加连接。
- [x] E 规范和历史记录（第一阶段的部分；后面每个阶段各自补）。
- [ ] F–I 其余页面。
- [ ] 更新视觉基线，PR 转为可审。

## 决策记录

- 2026-12-26：模型页保持两级（首页 → 连接详情），不把模型直接铺在首页。连接多了以后首页仍然一屏能看完。
- 2026-12-26：扁平化通过基础件应用到所有设置页，不只改模型页。
- 2026-12-26：窄屏（≤600px）下开关、按钮、下拉留在行尾，只有放不下时才换到标题下面。之前的规则是一律换行并撑满，和扁平的行不搭。
- 2026-12-26：设置行高度从 52px（紧凑 44px）降到 48px（紧凑 40px）。没有卡片内边距以后，原来的高度显得松。
- 2026-12-26：价格倍率从「计费与删除」移到「连接」分组，和协议、地址放在一起。它描述的是这个连接，不是一次性操作。
- 2026-12-26：Agent 服务器的命令块改成跟随主题的浅灰块，不再在浅色主题下用深色底。
- 2026-12-26：「参照已知模型填」先只列出用户已有连接里目录认得的模型。渲染进程现在拿不到完整的模型目录，要列全得加接口，留到以后。
- 2026-12-26：只交一个 PR，每个功能一个 commit，分阶段往同一个分支上加。阶段 1 完成后先开草稿 PR，全部做完再转为可审。

## 执行模式

- **交互模式**：人在线，逐步确认。

## 执行文档

- 交互模式：不另写执行文档。进度和决定记在上面的「进度记录」「决策记录」里。

## 收尾

按[计划指南](../../PLANS_GUIDE.md)「计划完成时」收尾。收尾前同步长期规则，记录未验证项和遗留，删除本计划和[索引](../README.md)登记。
