## [2027-01-01 15:57] | Task: 修复 Space 右栏标签关闭叉号紧贴文字

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T38，T43 / T46 / T50 返工）

### 📥 User Query

> 修复 Space 右侧面板标签文字紧贴关闭叉号的问题：选中/未选中标签在悬停和键盘聚焦时，文字与关闭按钮之间保留明确空隙，不缩小点击区域、不覆盖文字或状态点。用户截图约 576×110，「动态」选中，悬停「统计」时灰底关闭 × 紧贴「计」。
>
> T43 返工要求：避免窄栏误关隐藏标签，恢复 390px 六标签完整可见。320px 标题完全裁出时不能留下可见或可点击的孤立关闭按钮，透明态不能误关，活跃标签/关闭入口仍可达；390px 带「看板」蓝点时仍完整显示六个标签、不新增溢出菜单；兼顾 530px 悬停「统计」文字与 × 的 6px 间距、16px 点击区域、悬停不挤动邻居、键盘焦点和点击切换/关闭不串触，保留其他右栏共享用法。
>
> T46 补充：320px 点击动态后真实 Tab 两次到「统计」文字时标题仅露 4/26px、焦点不可辨（基线可完整滚入）；补齐浮动标签文字键盘聚焦滚入，恢复 480px 两主题完整交互覆盖，浅深主题 Tab2/Tab3 标题和焦点可见、× 16px 可达、Shift+Tab 反向也能滚入，不造成鼠标目标漂移、焦点丢失、Tab 选中变化或非浮动右栏副作用。
>
> T50 补充：修复 #305 Linux Chrome 下布局回归 6 个失败（386px 有点、376px 无点期望溢出但实测 303/303、293/293，以及 320px scroll 30 关闭叉几何前提不满足）。要求区分产品问题与测试假设，让临界宽度与裁切滚动位置依据独立实测的文字/按钮/视口几何构造，不硬编码 macOS 字体度量，不改已验收 UI。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（Space 右栏标签外壳、浏览器布局回归）、`.github/workflows/ci.yml`、`docs`

**Key Actions:**

- **修复模板（`RightPanelTabStrip.tsx`）**：Space 的 `floatingClose` 标签保留常规留白 `pl-2.5 pr-6`、关闭按钮 `right-0.5`、文字/蓝点距关闭按钮 6px；标签条加 `@container`，可用宽度不足 390px（约面板宽 473px 以下）切紧凑布局 `pl-0.5 pr-5`、关闭按钮 `right-0`，文字/蓝点距关闭按钮 4px。紧凑标签宽度回到原基线（两字 48、单字 35、带蓝点看板 58），390px 六个标签和蓝点完整显示且无溢出菜单；473px 起恢复常规留白。标签按钮 30px 高、关闭按钮 16×16，悬停/键盘聚焦/离开不改变标签或邻居位置；非 `floatingClose` 的普通右栏标签不走紧凑或浮层样式。
- **裁剪标题与键盘聚焦防护**：用 `isFloatingLabelClipped` 比较标签标题按钮与滚动区可见边界的矩形；布局变化、ResizeObserver 和滚动时 `syncClipped` 更新被裁切的标签集合。标题只要没有完整落在可视区内（完全裁出或只剩几像素），关闭按钮即不显示、不接收指针事件，点击处理里再用实时矩形二次拦截；键盘 Tab / Shift+Tab 聚焦浮动标签文字或关闭按钮时复用同一滚入逻辑（仅 `:focus-visible` 触发），先把整项 `scrollIntoView({ inline: "nearest" })` 并同步裁切状态，使标题、焦点和 16px 关闭按钮同时可达且不改变选中；鼠标按下不触发该滚动，保留点击目标稳定。滚动回可见位置后关闭入口恢复。
- **浏览器回归（`apps/desktop/scripts/test-space-panel-tab-layout.mjs`）**：真实 Chrome + `?mock=space&pushes=off`，覆盖 320/386/387/388/390/472/473/480/530/640px、浅深主题、看板蓝点有无（含恢复首版 480px 两主题完整交互），检查紧凑/常规 padding、4/6px 间距、16×16 关闭按钮、溢出阈值、悬停与键盘稳定、点击分离、右侧「+」/折叠按钮不重叠；新增 320 同坐标真实点击、主动横滚到 `scrollLeft=24/30` 时标题仅余 4px/0px、裁剪关闭按钮 pointer-events/悬停/鼠标与程序化点击均不误关、滚回恢复、活跃关闭可达；保留 320/390 主条连续 Tab 到「关闭 指令」并 Enter 仅关指令；新增真实点击动态后连续 Tab：Tab1 关闭动态、Tab2 统计文字完整可见且焦点/关闭按钮可用、Tab3 关闭统计、Shift+Tab 反向滚回被裁的统计与成员标题（320/390 浅深主题）；另验证普通会话右栏非 floating 标签保持原样。
- **文档同步**：更新右侧面板规范第 1 节（紧凑/常规阈值、4/6px 间距、390px 完整可见、裁剪标题关闭防护）；`FRONTEND_VERIFICATION.md` 更新新回归覆盖说明；`feature-release-notes.md` 保留当天原有标题和全部条目，仅修正本修复条目加入 390px 完整显示与裁剪防误关结果；纠正 `ci.yml` 过期「五个脚本」注释为六个。
- **T50 测试几何化（仅改回归，不改 UI）**：`test-space-panel-tab-layout.mjs` 去掉写死的 386/376、472/473 与 30px 滚动假设。每个主题先在 530px 探针页独立测量 6 个标签的 `Range` 文字宽度与滚动视口外壳几何（`panel.width - strip contentWidth` = 83px），据此推导紧凑/常规切换边界、带/不带蓝点的溢出边界（按现有 `>1px` 容差），实际运行边界 ±1 并独立断言；分组宽度/标签宽度/间距由探针文字宽 + 设计 padding/蓝点/间距几何核对，不再用当前页溢出结果作预期。320 裁切用例从成员标签文字右缘、关闭叉左缘与视口几何动态计算两个滚动位置（标题可见约 4px、标题全裁出且关闭叉几何完整可见），保留真实坐标点击、悬停、程序化点击、滚回恢复与活跃关闭。
- **T50 返工（仅补强测试与文档，不改 UI）**：验收指出 `aed2319c7` 把固定宽度契约也交给探针派生：14px 模拟下 390 带蓝点虽实际 `overflow=true`（316/281）仍 45 PASS；外壳右 padding +8 时 390 菜单已出仍 PASS，且 480 被当紧凑接受 4px；11.75px 非整数字宽下 `ceil` 把溢出边界多算 1px，373/363 误报。返工把固定 320/390/480/530/640（含 390 不带蓝点）钉成独立预期：320 有菜单且紧凑 4px，390/480/530/640 无菜单、六标题/蓝点/关闭按钮完整可点且 `scrollLeft=0`，390 紧凑 4px、480/530/640 常规 6px；固定无溢出用例在静止/悬停/焦点阶段强制六项组、关闭叉完整与命中区检查，不再由实测溢出放宽。仅实际临界宽度继续按探针文字宽 + 外壳几何推导，并按 Chromium 整数 `scrollWidth` 规则先取整内容宽与外壳再减 1px 容差（11.75px：291+83−1=373、281+83−1=363），临界覆盖溢出边界 ±1 与紧凑/常规切换边界 −1/本点/+1（默认新增 474 用例，总数 45→49）。

### 🧠 Design Intent (Why)

- 初版统一 `pr-6` 让每个两字标签宽 60px、六标签内容宽从 305px 增到 377px：390px 默认面板放不下，出现溢出菜单并让「统计」裁半、「指令」消失；320px 自动滚动后首标签标题全部裁出、透明 × 仍可命中导致误关。直接加宽不能同时满足 390px 完整可见，因此在容器可用宽度不足时改用紧凑留白，把标签宽度压回原基线同时保住 16×16 关闭按钮和至少 4px 空隙；530px 等宽栏保持 6px 空隙。
- 仅靠紧凑布局仍不能防止手动横向滚动时出现“标题只剩几像素、16px 关闭叉完整可见”的孤立按钮，所以关闭按钮的可交互与显隐必须依赖标题在滚动区内的实时可见性；键盘焦点先滚入整项可以同时保证鼠标不误关与键盘关闭入口可达。已有 320 溢出菜单内键盘关闭缺陷属于原有问题，本次按要求不扩修。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：返工回归先在 `1e61ee48a` 上复现失败——320 紧凑 padding 仍是 10px、320 活动动态 `scrollLeft=38` 而非 0、390 带蓝点仍溢出（`377/281`）、390 无蓝点溢出（`367/281`）、386/387/388/472/473 临界宽度不符；T46 新增真实 Tab 步骤在 `adde38d85` 上先失败于 `320/light/focus-scroll/Tab2: label clipped after Tab focus (scrollLeft 0)`（dark 相同）；修复后 43 组全部 PASS（原 37 组 + 480px 浅深完整交互 2 组 + 320/390 浅深 Tab/Shift+Tab 聚焦滚入 4 组）。T46 实测：320px 点击动态后 Tab1 关闭动态、Tab2 统计文字 26/26px 完整且 `scrollLeft=42`、× 16px/opacity1/pointer auto、Tab3 关闭统计焦点与标题完整；滚动距离未硬编码；Shift+Tab 反向聚焦被裁标题时同样滚入；鼠标坐标、滚动防误关、390 六标签、530/蓝点间距与普通右栏全部保持。此前 T43 实测：390px 带蓝点 `overflow=false`、`307/307` 六标签+蓝点完整、`scrollLeft=0`；390 无蓝点无溢出；387/388/472/473 临界符合预期；530px `pl=10/pR=24`、文字与蓝点间距 6px；320px 静止 `scrollLeft=0`，同坐标命中「成员」标签并只切换不关闭；主动横滚 24/30 时成员标题可见 4/0px、关闭叉几何可见 16px 但 `pointer-events:none`、悬停 opacity=0、鼠标与程序化点击均不关闭，滚回后恢复；320/390 浅深色 Tab 5 次到「关闭 指令」并 Enter 仅关闭指令；普通右栏保持 `pr=6px`、关闭按钮 static、间距 10px。修复前后截图与量测：T43 在 `tmp/bug5-rework/before/`、`tmp/bug5-rework/after/`；T46 在 `tmp/bug5-t46/`（前后 320 浅深色 Tab2/Tab3 对照 PNG + `measurements.json`，日志 `test-t46-before-fix.log`、`test-t46-after-fix.log`）；T50 在 `tmp/bug5-t50/`（`old-sim-11.5px.log`、`new-mac.log`、`new-sim-11.5px.log`、`new-sim-14px.log` 与隔离脚本）；原 `tmp/bug5/`、`tmp/t41/`、`tmp/t44/`、`tmp/t47/` 证据保留。
- **T50 红绿验证**：CI 红灯日志 `logs/bug5-ci-53119323038.log` 为 Linux Chrome 下 6 个失败（386/376 溢出边界与 320 scroll 30 前提）。本机隔离以注入 `font-size: 11.5px` 模拟更窄字体度量，旧脚本复现**完全相同的 6 个失败**（`tmp/bug5-t50/old-sim-11.5px.log`：386/light、386/dark 期望 overflow=true 得 303/303；376/light、376/dark 得 293/293；320/light、320/dark scroll 30 关闭叉几何前提）；证明是测试按 macOS 13px 字体（2 字 26px、1 字 13px，边界 387/377、紧凑切换 473）硬编码的假设，非产品回归。改造后正常 macOS 字体 45/45 PASS（`new-mac.log`，边界 387/377、regularFirst473）；同一 11.5px 窄字体 45/45 PASS（`new-sim-11.5px.log`，测得文字 23/11.5px，推导边界 371/361、regularFirst473，实际覆盖 370/371/372 与 360/361/362）；更宽的 14px 字体当时也 45/45 PASS（`new-sim-14px.log`，边界 398/388），但该结果暴露固定 390 契约被放宽，已由下方 T50 返工纠正。原 320/390/480/530/640 固定宽度、蓝点、Tab/ShiftTab 与鼠标点击用例全部保留。
- **T50 返工验证**：`aed2319c7` 证据保留在 `tmp/bug5-t50/`，返工证据在 `tmp/bug5-t50-rework/`。默认 macOS Chrome 49/49 PASS（边界 387/377、regularFirst473，固定 320 有菜单，390 带/不带蓝点无菜单 4px，480/530/640 无菜单 6px，临界新增 474）；11.5px 模拟 49/49 PASS（边界 371/361，390 无菜单）；11.75px 小数字宽 49/49 PASS（文字宽 23.50/11.75，边界 373/363，372/373/374 与 362/363/364 分别 true/false/false，390 无菜单）；14px 宽字体负对照 47 PASS/2 FAIL（390 light/dark 期望 overflow=false，实测 316/281，准确失败）；正常字体 +8px 右 padding 负对照 45 PASS/4 FAIL（390 light/dark 期望无菜单实测 305/273，480 light/dark 期望常规 6px 实测紧凑组宽 48 而非 60）；重叠负对照失败 `text is -4px from close`，裁切关闭叉可点负对照失败 `clipped-title close must be non-interactive`。固定宽度无溢出时静止/悬停/焦点阶段均检查六标签、关闭叉完整和命中区，320 裁切/滚回与 Tab/焦点/普通右栏断言保留。
- **T50 / 返工工程复跑**：定向 Vitest（`right-panel-tab-strip`、`space-right-panel`）7 项通过；Desktop typecheck、`pnpm lint`、`pnpm check:guard-data`、`pnpm check:docs`、`pnpm check:current-docs`、`node scripts/desktop-release.mjs check-notes`、`npm run ci` 通过；`pnpm test:changed` 16 个单元通过（首轮 `markdown-editor-shell` 一项与本改动无关的时序抖动失败，单独复跑 19 项通过，完整重跑通过；首次日志在 `tmp/bug5-t50/`；返工后上述检查全部复跑通过，日志在 `tmp/bug5-t50-rework/`）。
- **工程检查（T46 重跑）**：定向 Vitest（`right-panel-tab-strip`、`space-right-panel`）7 项通过；`pnpm test:changed` 16 个单元通过（desktop 396 个文件 4480 项通过，2 个文件 / 7 项既有跳过，4 项 expected fail；脚本测试 181 项通过）；Desktop typecheck、`pnpm lint`、`check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`、`check:ipc-channels`、`check:perf-guards`、`check:hot-path-reads`、`check:scale-tests`、`check:guard-data`、`npm run ci`、`check:current-docs`、`check:docs`、`check-notes` 通过；site `test` 59 项、`check`、`build`、`fonts:check` 通过（fonts:check 仅提示既有子集缺 20 个字）。
- **未验证**：只在浏览器 renderer 的 `?mock=space` / `?mock=long-session` 场景验证，未在真实 Electron 窗口目视验收；本地为 macOS Chrome，CI 的 Linux Chrome 尚未实际运行更新后的脚本；未重跑 `test:visual`（Space 右栏不在现有静态视觉基线场景中，基线未改）和 `test:a11y`；既有 320 溢出菜单内嵌关闭按钮的键盘缺陷未修（原问题，非本次引入）。
- **遗留**：无（320 溢出菜单键盘关闭问题按协调要求另开处理）。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/right-panel/RightPanelTabStrip.tsx`
- `apps/desktop/scripts/test-space-panel-tab-layout.mjs`（新增）
- `apps/desktop/package.json`
- `.github/workflows/ci.yml`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/design-docs/frontend/front-右侧面板与文件渲染规范.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-1557-space-panel-tab-close-gap.md`（新增）
