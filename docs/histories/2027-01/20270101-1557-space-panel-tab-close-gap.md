## [2027-01-01 15:57] | Task: 修复 Space 右栏标签关闭叉号紧贴文字

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T38）

### 📥 User Query

> 修复 Space 右侧面板标签文字紧贴关闭叉号的问题：选中/未选中标签在悬停和键盘聚焦时，文字与关闭按钮之间保留明确空隙，不缩小点击区域、不覆盖文字或状态点。用户截图约 576×110，「动态」选中，悬停「统计」时灰底关闭 × 紧贴「计」。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（Space 右栏标签外壳、浏览器布局回归）、`.github/workflows/ci.yml`、`docs`

**Key Actions:**

- **修复模板（`RightPanelTabStrip.tsx`）**：Space 面板的 `floatingClose` 标签把右侧留白从 `pr-3`（12px）改为 `pr-6`（24px）。关闭按钮仍绝对定位在 `right-0.5`，保持 16×16 点击区域；标签按钮保持 30px 高和原文字宽度。文字与关闭按钮之间留 6px，带「看板」蓝点的标签蓝点与关闭按钮之间也留 6px，悬停/键盘聚焦/离开不改变标签宽度或邻居位置。
- **浏览器回归（新增 `apps/desktop/scripts/test-space-panel-tab-layout.mjs`）**：在真实 Chrome 中打开 `?mock=space&pushes=off`，进入「结算页改版」Space，用真实 view-store 动作显示看板蓝点；覆盖 320/390/480/530/640px 面板宽度和浅深主题，检查选中/未选中/两字/一字/带蓝点标签在静止、鼠标悬停、键盘聚焦标签与关闭按钮时的文字空隙、蓝点空隙、16×16 关闭按钮和 30px 标签高度、标签/邻居几何不变、命中测试、标签点击切换与关闭点击分离，以及右侧「+」/折叠按钮与窄面板溢出下拉不重叠。脚本已接入 `package.json` 和 CI「桌面端浏览器回归」。
- **文档同步**：更新右侧面板规范第 1 节的关闭按钮留白与 450px 溢出阈值说明；`FRONTEND_VERIFICATION.md` 登记新回归与六个浏览器脚本；`feature-release-notes.md` 在当天原有条目标题和全部条目基础上，仅追加一条问题修复。

### 🧠 Design Intent (Why)

`floatingClose` 标签原本右留白只有 12px，但 16px 宽的关闭按钮从右侧 2px 处开始浮在标签上，导致关闭按钮左边界覆盖文字最后 6px；带 6px 蓝点的「看板」标签中蓝点整颗被关闭按钮盖住，顶部层级又让关闭按钮抢占点击命中。关闭按钮必须保持 16×16 且不改变悬停布局，因此只能在标签右侧常驻预留关闭按钮 + 空隙的尺寸；24px 右留白（2px 右距 + 16px 按钮 + 6px 空隙）用现有 spacing token `pr-6` 实现，且不会造成悬停/聚焦抖动。默认 390px 面板因此放不下六个标签，改由已有的右侧溢出下拉兜底；约 450px 起六个标签全部可见。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：新增浏览器回归在旧实现上失败于 `320/light/rest/成员: text is -6px from close (expected ≥ 4px)`；修复后 320/390/480/530/640px × 浅深主题 10 组全部通过（文字与蓝点空隙 6px、16×16 关闭按钮、30px 标签、悬停/键盘/点击分离与溢出/右侧控件均通过）。修复前后截图和测量结果保存在忽略目录 `tmp/bug5/before/`、`tmp/bug5/after/`。
- **工程检查**：定向 Vitest（`right-panel-tab-strip`、`space-right-panel`）7 项通过；`pnpm test:changed` 16 个单元通过（desktop 396 个文件、4480 项通过，另有既有的 2 个文件 / 7 项跳过和 4 项 expected fail；脚本测试 181 项通过；首次运行因本工作树未构建 `dist-electron` 失败，补跑 `build:electron` 后通过）；Desktop typecheck、`pnpm lint`、`check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`、`check:hot-path-reads`、`check:scale-tests`、`check:guard-data`、`npm run ci`、`check:docs`、`check-notes` 通过；site `test` 59 项、`check`、`build`、`fonts:check` 通过（fonts:check 仅提示既有子集缺 20 个字，按现有分片回退，不阻塞）。
- **未验证**：只在浏览器 renderer 的 `?mock=space` 场景验证，未在真实 Electron 窗口目视验收；本地 Chrome 为 macOS，CI 的 Linux Chrome 尚未实际运行新脚本。`test:visual` 在本机（darwin arm64）因只认 Linux x64 基线而拒绝比对；Space 右栏不在现有视觉基线和 axe 的静态场景列表中，未运行 `test:a11y`，也没有修改任何视觉基线或 a11y 基线。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/right-panel/RightPanelTabStrip.tsx`
- `apps/desktop/scripts/test-space-panel-tab-layout.mjs`（新增）
- `apps/desktop/package.json`
- `.github/workflows/ci.yml`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/design-docs/frontend/front-右侧面板与文件渲染规范.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-1557-space-panel-tab-close-gap.md`（新增）
