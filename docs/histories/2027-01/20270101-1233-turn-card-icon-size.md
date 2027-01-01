## [2027-01-01 12:33] | 轮尾卡片图标相对外框放大到约 2/3

### 🤖 Execution Context

Space 成员「前端开发（DeepSeek B）」，在从 main 拉出的修复分支工作树里修改；用本地 Vite renderer 的 `?mock=turn-deliverables` 场景在 Chromium（playwright-core）里实测。

### 📥 User Query

> 桌面端轮尾「已编辑」改动卡卡头左侧的黄色 JS 图标比外面的圆角方框小很多，方框里空了一圈。图标和外框的相对尺寸、内边距要合适，图标在方框里视觉居中，和右边的文件名、增删行数放在一起协调。

### 🛠 Changes Overview

- `turn-tail/TurnChangesCard.tsx`：新增并导出 `TURN_CARD_ICON_SIZE = 26`，单文件改动卡和多文件卡的 `kind="code"` 图标都用它（原来是 20）。
- `turn-tail/TurnDeliverables.tsx`：交付卡改用同一个 `TURN_CARD_ICON_SIZE`（原来也是 20），两张卡保持一致比例。
- `renderer/test/turn-tail.test.tsx`：新增两条回归用例，按 DOM 里的外框 `size-*` 和图标 svg 的 `width` 钉住「图标 / 外框」比例（改前 20/40 = 0.5 会失败），覆盖单文件 code 方形图标、多文件 `kind="code"`、改动卡 / 交付卡同比例、同一张交付卡里 markdown 字形与 code 方形图标混排。

### 🧠 Design Intent (Why)

- 40px 外框（`size-10`）保持不动，只把图标从 20px 放大到 26px（约 2/3）：外框本身、卡头 60px 高度、文件名和增删行数的位置都不变。
- code 图标自带的圆角方形底色是 18×18 / 20 viewBox，26px 时画出来约 23.4px；传统文档字形 26px 时高 26px、宽 23px。两类图标四周都留 7–8.5px，视觉大小接近，不再是一类合适另一类过大或过小。原来 20px 时 code 底色只有 18px，四周空 11px，所以显得空了一圈。
- 改动卡和交付卡共用同一个常量，避免以后只改一张卡导致相邻卡片比例不一致。

### 验证

- 回归测试：改实现前 `pnpm test apps/desktop/src/renderer/test/turn-tail.test.tsx` 两条新用例按预期失败（`expected 0.5 to be greater than or equal to 0.6`），改后该文件 12 条全部通过。
- 检查：`pnpm lint`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme`、`pnpm --filter @actspace/desktop typecheck` 通过。
- `pnpm test:changed`：静态检查全过；`@actspace/desktop` 4465 条通过，2 条与本次无关的日期敏感用例失败（`harness-stats-page.test.tsx` 跨年字符串排序、`space-panel-stats.test.tsx` 归档日期文案）；另有两个 `scripts/test` 用例因新工作树未构建 `dist-electron/main` 缺少模块而失败。
- 浏览器实测（`?mock=turn-deliverables`，1280 / 480 宽，浅色 / 深色，每个组合的结果一致）：
  - 外框始终 40×40px；图标 svg 20→26px，svg 距外框四边 10→7px；图标中心与外框中心偏差 0/0。
  - code 方形图标着墨范围 18×18→23.4×23.4px（JS 约 22.9px，受图标内嵌 artwork 影响），四周留白 11→8.3/8.6px，占外框 58.5%。
  - 传统文档字形着墨范围 17.7×20→23.01×26px，左右留白 11.15→8.49px、上下 10→7px，占外框高度 65%。
  - 改动前后卡片截图像素尺寸完全一致，卡头高度、卡片宽高、文件名与增删行数排版未变。
  - 为实测黄色 JS 单文件卡，临时把 mock 第三轮改成编辑 `src/app.js`；截图和量测完成后已还原，未提交该 mock 改动。截图与逐项数字在任务记录里给出的临时目录。
- 截图基线 `apps/desktop/scripts/visual-baseline/turn-deliverables-{light,dark}.png` 会因图标变大而变化，已按 PR #300 的 CI `visual-diff` 产物更新，见下节。

### CI 视觉基线更新（PR #300）

- CI run `53090893571`、job `164401983943` 的 Linux x64 视觉比对在 `turn-deliverables` 场景的浅 / 深两张图上分别报 1855 / 1857 个像素差异（颜色最多差 232 / 199 级）。用仓库的 `visual-compare.mjs` 复算 artifact 的 actual 与仓库基线得到同样的数字；artifact 里的 expected 与更新前的仓库基线逐字节一致（浅色 sha256 `7faba0c4b3bc5a2820a353ba06e37edc16e638f5efdedbbb24135d5b64e22a38`，深色 `561e8a7f12703eb45a0fa07fe7789c457b7c085ce1ec3a6af0903c11ab70cb64`），来源与当前分支一致。
- 逐像素差异只有两类，均由卡头图标 20→26px 引起，没有文字、边框、外框或布局变化：
  - 4 个完整可见的卡片图标（浅色 1719 / 深色 1723 个像素）：交付卡 `chart.json` x[365,390] y[101,126]、`slides.pptx` x[794,817] y[101,126]、改动卡 `report.md` x[366,389] y[422,447]、交付卡 `report.md` x[366,389] y[493,518]。
  - 顶部「当前轮提问」渐隐遮罩下透出的第一行两张交付卡图标像素（浅色 136 / 深色 134 个）：y[46,51]、x[366,389] 与 x[794,817]，最大只差 2 级；位置正好等于放大后两个图标的着墨横向范围，是遮罩顶部渐隐（接近不透明）把下方图标变化削弱成 1–2 级色差。
- 只把该次 CI 的 actual PNG 换进 `apps/desktop/scripts/visual-baseline/turn-deliverables-{light,dark}.png`：替换后 sha256 浅色 `9ae513b8d337e183ac675c601dd7f835d0e7ce835b70cc2362da1ac318a9b120`、深色 `8469f51e28ae6e720edefc59614fa451e204b2cb52099d2559028a233e95a466`，与 artifact actual 完全一致；未改阈值、脚本、mock 或其它基线。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在 Electron 真实窗口里看实际渲染，只验证了浏览器 renderer mock；图标变化对真实桌面窗口观感的影响需要 Electron 或用户截图确认。
- **验证方式**：macOS 本地不能跑逐像素比对（基线只认 Linux x64），`turn-deliverables` 浅 / 深两张基线已用 PR #300 CI 的 `visual-diff` actual PNG 更新，待 CI 重跑确认通过。
- **遗留**：按任务要求没有改 `docs/releases/feature-release-notes.md`，用户可见的结果待协调 Agent 合并时补入。
- **遗留**：`pnpm test:changed` 中与本次无关的 2 条日期敏感用例和 2 个缺 `dist-electron` 构建产物的脚本用例未修。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/turn-tail/TurnChangesCard.tsx`
- `apps/desktop/src/renderer/components/turn-tail/TurnDeliverables.tsx`
- `apps/desktop/src/renderer/test/turn-tail.test.tsx`
- `apps/desktop/scripts/visual-baseline/turn-deliverables-light.png`
- `apps/desktop/scripts/visual-baseline/turn-deliverables-dark.png`
