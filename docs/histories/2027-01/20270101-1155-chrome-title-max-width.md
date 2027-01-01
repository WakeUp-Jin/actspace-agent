## [2027-01-01 11:55] | Task: 修复顶部标题栏长标题不省略

### 🤖 Execution Context

- **Agent ID**: `前端开发 (agt_549c5e39-bd46-4ff6-9753-ccf8357e738b)`
- **Base Model**: `Claude Sonnet 5.6`
- **Runtime**: `ActSpace`

### 📥 User Query

> 打开标题很长的会话时，窗口顶部脉搏图标后面的会话标题会一直向右延伸到接近右侧按钮的位置才出现省略号，中间没有留白。给顶部标题设一个显示宽度上限，超出时单行省略；短标题保持自然宽度；窄窗口时标题给右侧按钮让位，按钮不能被挤出或挤压；只改显示，不改保存的标题。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer 样式与测试、前端布局设计文档

**Key Actions:**

- **标题显示上限**：`styles/tokens.css` 新增 `--window-chrome-title-max-width: 420px`，取与标题悬停预览卡同宽的值。
- **单行省略与收缩**：`styles/electron.css` 的 `.chrome-title`、`.chrome-title-heading` 把 `max-width: 100%` 改为 `min(100%, var(--window-chrome-title-max-width))`，`.chrome-title` 补 `min-width: 0`；沿用既有 `overflow: hidden`、`text-overflow: ellipsis`、`white-space: nowrap`。
- **设计文档**：`docs/design-docs/frontend/front-工作台布局与面板交互规范.md` 补顶部标题宽度规则。
- **回归测试**：`test/sidebar.test.tsx` 的 `WindowChromeBar` 增加 `title width cap` 用例，锁住上限与省略声明、短标题不被拉伸、窄窗下标题槽可收缩且按钮不收缩，以及标题与右侧按钮的 DOM 归属。

### 🧠 Design Intent (Why)

- 原来标题只受父级 `100%` 约束，父级 `.chrome-center-title` 是 `flex: 1 1 auto`，长标题会铺满整个中间栏直到右侧操作区前才截断。问题在标题自身缺少显示上限，与保存的标题或数据无关，因此只改 CSS 显示层。
- 上限取 420px，与 `CHROME_TITLE_HOVER_CONTENT_CLASS` 的悬停预览卡宽度一致，宽窗下标题右侧留出明显空白；用 `max-width` 而不是固定 `width`，短标题按内容自然宽度显示。
- `min(100%, 420px)` 让窄窗时上限退化为中间栏可用宽度；配合 `.chrome-center-title { min-width: 0; flex: 1 1 auto }` 和操作按钮组 `flex: 0 0 auto`，标题先压缩、按钮尺寸不变。600px 以下沿用原有隐藏标题规则。
- 只改桌面端 `WindowChromeBar`：Web 端没有这套 chrome 标题，Space 标签栏通过 `center` 槽渲染、不受这四个标题类名影响。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：未在真实 Electron 窗口目视查看；深色主题未单独截图核对（颜色未改，仅布局宽度变化）。已在浏览器 renderer（`?mock=long-session`，Chrome headless）量过 1280 / 700 / 610 / 480px：短标题 48px 自然宽、长标题 420px 且省略、610px 标题缩到 333px 给操作按钮让位、480px 按规则隐藏且右侧按钮 22px 完整可见、无横向溢出。`test:visual` 基线未在本地重跑（基线只认 Linux x64），现有场景标题都短于上限，预期视觉不变。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/styles/electron.css`
- `apps/desktop/src/renderer/styles/tokens.css`
- `apps/desktop/src/renderer/test/sidebar.test.tsx`
- `docs/design-docs/frontend/front-工作台布局与面板交互规范.md`
