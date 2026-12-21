## [2026-12-21 14:00] | Task: 轨迹页的颜色并到系统色板

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：轨迹页的颜色并到系统色板，修掉对比度只有 2.13 的说明文字。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer 样式、轨迹组件）、`apps/web`（token 副本）、`scripts`（主题检查）、`docs`

**Key Actions:**

- **轨迹页改用系统 token**：`styles/trajectory.css`、`styles/json-tree.css` 里的文字、底色、边框、悬停、选中、焦点、错误、差异行全部改成 `--act-color-*`。`tokens.css` 里照搬 DSH 的 36 个 `--act-trajectory-*` 颜色和阴影（浅色、深色、跟随系统各一份，共 108 行声明）删掉。
- **类别色取图表色板**：用户 1 号蓝、工具和子工具 2 号青、助手 3 号紫、上下文 4 号陶土、系统和已压缩 6 号灰。每个类别三个 token（本色、`-soft`、`on-`），加时间轴的三种底（`--act-trajectory-timeline*`），用 `color-mix` 派生，只在 `:root` 写一遍。
- **蓝色退出选中和焦点**：选中行的导轨、选中页签的字和下划线、当前轮次改成中性墨色；所有 `:focus-visible` 改用 `focus-ring`；时间轴选区从蓝色 12% 改成墨色 6%（拖动时 8%）。
- **类名去掉色名**：`tj-user` → `tj-kindUser`、`tj-contextGreen` → `tj-kindContext`、`tj-assistantVioletBright` → `tj-kindAssistant`、`tj-toolAmber` → `tj-kindTool`、`tj-subtoolAmber` → `tj-kindSubtool`、`tj-systemNeutral` → `tj-kindSystem`、`tj-compacted` → `tj-kindCompacted`。
- **时间轴色块去掉默认的 `opacity: 0.78`**：色块本身就要过 3:1，不再先调淡。
- **`check:frontend-theme` 加两项**：类别色在三个主题分支里按那个分支的取值重算对比度（标签上的字 4.5、色块 3）；`var(--act-*)` 没给回退值时引用的变量必须有定义。`resolveHex` 支持 `color-mix(in srgb, A p%, B)`，主题块没重写的 token 回落到浅色块的写法。
- **Web 的 token 副本**：删掉没有任何代码引用的 `--act-trajectory-*`、`--act-json-*`（130 行声明）。

### 🧠 Design Intent (Why)

轨迹页原来是第二套色板：颜色从 DSH 抄来，不在 `check:frontend-theme` 的检查范围里，所以对比度不够一直没被发现。在真实页面上量（四个样例、每种记录的每个详情页签、浅色和深色，20736 个采样去重后 212 组），改前有 56 组不达标：浅色 46 组，深色 10 组。最低的是选中行上的箭头和请求圆点 1.78，时间轴的泳道标签、搜索框占位符 2.13；五种类别标签上的字在浅色下都不到 4.5（工具 2.58、上下文 2.82、子工具 3.05、用户 3.60、助手 3.69）。改后同一套量法 0 组不达标。

没有保留一层 `--act-trajectory-label-*` 之类的别名去指向系统 token：别名层只会让人以为轨迹页还有自己的色板。类别色也不另起色值，图表色板里已经有五种互相能区分的颜色，而且浅色、深色各有一套。

类别色只写一遍，是因为三个主题块在浏览器里都落在 `:root` 上，`color-mix` 里引用的 token 在各分支有自己的值，派生值自己跟着变；抄三份只是多出两份要同步的写法。代价是检查脚本要会算 `color-mix`，所以这次给它补上了。

工具用青色而不是陶土色：出错的红色色块和工具色块排在同一条泳道上，陶土色和红色太近。绿色（图表 5 号）不用，绿色在应用里只表示运行状态。

时间轴选区的底写成不透明的 token（原来是半透明的蓝色叠层），检查脚本才能算出色块在选区上的对比度。选区层下面只有时间轴自己的底色，两种写法看起来一样。选区的深浅是按对比度定的：浅色的工具色块在白底上 3.59，选区 6% 时 3.21，拖动 8% 时 3.07；原来拖动时 18%，换成墨色后色块会掉到 3 以下。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Vite 开发服务器加 mock 数据上用 Chrome 看过（`?mock=long-session&trajectoryFixture=…`、`?mock=subagent-trajectory`），没有在 Electron 窗口、macOS 和 Windows 上看过；系统字体不同，字形粗细会有差别，色值不会变。
  - 选了强调色时轨迹页的焦点框会跟着变（和其它页面一样）。只看了默认、蓝、橙三种，紫和粉没有截图。
  - 「跟随系统」分支没有单独截图：它和深色分支的 token 值相同，检查脚本两个分支都算过。
  - 对比度量的是四个样例能走到的状态；被时间范围或搜索排除、有意调暗的行和色块不在量的范围里。
- **遗留**（已登记 `docs/exec-plans/tech-debt-tracker.md`「轨迹页样式的遗留」）：
  - `trajectory.css` 里约 20 个类名在组件里已经找不到，这次只换了它们引用的颜色，没有删。
  - 助手色块里「等首个 token」的那一段是助手色的 54%，在时间轴底色上浅色 2.11、深色 2.52，不到图形的 3:1；改前也是这个做法。
  - 焦点框的粗细没有动，还是 DSH 的 1px（个别 2px），全局的是 3px。
  - JsonTree 的语法色和聊天区代码高亮是两套；`--act-analysis-*` 六个 token 没有组件用。

### 📁 Files Modified

- `apps/desktop/src/renderer/styles/tokens.css`
- `apps/desktop/src/renderer/styles/trajectory.css`
- `apps/desktop/src/renderer/styles/json-tree.css`
- `apps/desktop/src/renderer/components/trajectory/TrajectoryRow.tsx`
- `apps/desktop/src/renderer/components/trajectory/details/DetailPanel.tsx`
- `apps/web/src/styles/tokens.css`
- `scripts/check-frontend-theme-colors.mjs`
- `scripts/test/frontend-design-tokens.test.mjs`
- `docs/design-docs/frontend/front-轨迹视图规范.md`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
