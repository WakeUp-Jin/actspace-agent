## [2026-12-20 21:20] | Task: 文字色分档：加深浅色主题的次要文字，占位符统一到 faint，主题检查加文字对比度门槛

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 都按照你的推荐来吧，我不是很擅长这种细节性的审美东西，都按照你的推荐来吧。

来自前端审计的「弱化文字对比度不够」一项。之前出过三个方案（合并成一档、两档一起加深、拉开）和占位符的两种归法，推荐的是「拉开」和「占位符统一到 `faint`」。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（`styles/tokens.css`、11 个组件文件里的占位符类名）、`apps/desktop/public/monitor/monitor.css`、`apps/web/src/styles`（`tokens.css`、`list.css`、`session.css`）、`scripts/check-frontend-theme-colors.mjs` 和它的测试、文档。

**Key Actions:**

- **色值**（桌面端和 Web 端的 `tokens.css` 一起改，深色的 `data-theme="dark"` 和跟随系统两个分支都改）：

  | token | 浅色 | 深色 |
  |---|---|---|
  | `text-muted` | `#676762` → `#4f4f4a` | `#b5b5ae`，不动 |
  | `text-faint` | `#72726b` → `#666660` | `#96968f` → `#989891` |
  | `text-subtle` | `#85857e` → `#82827b` | `#787870` → `#7a7a72` |

- **资源监控悬浮窗**：`monitor.css` 不加载主应用的样式，自己抄了一份文字色，同步改成上表的值。
- **占位符**：桌面端 12 处 `placeholder:text-text-subtle` 改成 `placeholder:text-text-faint`，改完 23 处输入框写法一致；Web 端 2 处 `::placeholder` 同样改。
- **检查脚本**（`check:frontend-theme`）加两条：
  - 四档文字色 × 八种底色的对比度门槛。`text`、`text-muted`、`text-faint` 不低于 4.5，`text-subtle` 不低于 3。浅色、深色、跟随系统三个分支都查，桌面端和 Web 端都查。token 的值是 `var(--另一个 token)` 时在同一个块里接着找，找不到六位 hex 就报错。
  - 占位符不许用 `text-subtle`，类名和 CSS 的 `::placeholder` 两种写法都拦。
- **测试**：`scripts/test/frontend-design-tokens.test.mjs` 加 4 个用例；夹具里八种底色改成白色（原来所有 token 同一个颜色，文字和底色一样，新检查会先报错）。
- **文档**：视觉 token 规范 §1 第 5 条（占位符归 `faint`）、§2（色值表、对比度门槛、监控悬浮窗那份抄的色值）、§5.6、§13；新功能开发清单 §2 加一行；技术债登记把「弱化文字的对比度」一行换成「检查脚本看不到的三类」；发布记录。

### 🧠 Design Intent (Why)

- **原来有两个问题。** 一是 `faint` 在浅色主题的侧栏、`surface-subtle`、悬停、选中四种底色上不到 4.5（最低 3.80），深色主题在浮层和选中底色上是 4.40。二是 `muted` 和 `faint` 几乎分不开，两档之间的对比度只有 1.17。
- **为什么选「拉开」。** 只把 `faint` 加深到过线，它就贴到 `muted` 上：两档一起加深的方案，两档之间是 1.20；合并的方案干脆只剩一档。把 `muted` 也加深，两档之间到 1.42，和深色主题原来的 1.44 是一个量级，层级还看得出来。代价是浅色主题里用 `muted` 的文字（25 个页面上量到 552 处）都明显变深。
- **取的都是刚过门槛的值。** 浅色 `faint` `#666660` 在选中底色上 4.53，再浅一级 `#676761` 是 4.46；`subtle` `#82827b` 是 3.03，再浅一级 2.99。深色 `faint` `#989891` 4.51、`subtle` `#7a7a72` 3.02，再暗一级分别是 4.45、2.98。这样弱化的观感留得最多，但没有余量，规范里写了改之前先跑检查。
- **深色只微调。** 深色原来只差选中行和浮层那一格，`muted` 本来就够（最低 6.35），所以只动两个值，肉眼几乎看不出。
- **占位符归 `faint`。** 占位符告诉用户这里填什么，是要读的字。原来 12 处用 `subtle`、11 处用 `faint`，`subtle` 在输入框底色上是 3.71（浅色）和 3.46（深色）。
- **`subtle` 的门槛是 3。** 它只给箭头、分隔点这类装饰用，按图形的 3:1，不按正文。
- **检查放在 `check:frontend-theme`。** 这个脚本已经在读 `tokens.css` 的三个分支，也有算对比度的函数（原来只给强调色用），CI 的仓库卫生检查会跑它。
- **测试不绑定真实色值。** 用例都在夹具上改一个值看报不报错。「新检查在改动前的代码上会失败」是单独验的，见下面。

### 验证

对比度按 WCAG 2.1 相对亮度算，向下取两位。

- **色值矩阵**（每档文字色在八种底色上的最低值，改前 → 改后）：

  | | 浅色 | 深色 |
  |---|---|---|
  | `text-muted` | 4.46 → 6.46 | 6.35，不变 |
  | `text-faint` | 3.80 → 4.53 | 4.40 → 4.51 |
  | `text-subtle` | 2.91 → 3.03 | 2.94 → 3.02 |
  | `muted` 和 `faint` 之间 | 1.17 → 1.42 | 1.44 → 1.40 |

- **新检查在改动前的代码上**：退出码 1，55 条。桌面端和 Web 端各 21 条对比度，加桌面端 11 个文件、Web 端 2 个文件的占位符。
- **在页面上量**：渲染端开发服务加浏览器 mock，headless Chrome；改动前和改动后各起一个服务，不覆盖任何样式变量，读页面上真实渲染出来的颜色，和它下面叠出来的底色算对比度。25 个页面，浅色、深色各一遍，每个主题 2,680 个元素，其中不带透明度的四档文字色 2,392 个。

  | | 浅色 改前 → 改后 | 深色 改前 → 改后 |
  |---|---|---|
  | `faint` 文字（483 处）里不到 4.5 的 | 186 → 0 | 3 → 0 |
  | `faint` 文字的最低值 | 3.80 → 4.53 | 4.40 → 4.51 |
  | `muted` 文字（552 处）的最低值 | 4.93 → 7.15 | 6.35，不变 |
  | 占位符（18 处）里不到 4.5 的 | 18 → 0 | 16 → 0 |

  浅色的 186 处是侧栏 167、`surface-subtle` 16、选中行 3。
- **480px 窄窗**：改动后的服务上同样的 25 个页面再量一遍（480×740），四档文字色没有不到门槛的。
- **变异验证**：对检查脚本和夹具做 18 处改动（去掉整个矩阵、门槛写错、少查一个分支、漏一种底色、不跟 `var()`、解析失败不报错、四舍五入、去掉占位符规则的任一半、夹具改回同色），每一处都有用例失败。
- `pnpm check:frontend-theme`、`pnpm check:frontend-tokens`、`node --test scripts/test/frontend-design-tokens.test.mjs`（34 个用例）通过；其余检查和全量测试见 PR。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Electron 窗口里看。数字和截图都来自浏览器 mock 加 Linux 上的 headless Chrome；macOS、Windows 的字体渲染下浅色主题看起来重不重，没看过。
  - 资源监控悬浮窗和 Web 端只按色值算过对比度，没有在浏览器里量。
  - 页面实测只覆盖 25 个 mock 页面当时显示出来的状态，弹层、菜单、对话框大多没打开。色值矩阵是所有组合都算过的。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md` 的「前端设计 token 遗留」）：检查只比 token 的色值，看不到三类：文字上再叠 `opacity` 的（回复下方的操作图标、离线服务器那一行）、语义色（危险色、信息色）、代码高亮色。这三类里不到门槛的实测值都写在那一行里。

### 📁 Files Modified

- `apps/desktop/src/renderer/styles/tokens.css`
- `apps/web/src/styles/tokens.css`
- `apps/desktop/public/monitor/monitor.css`
- `apps/desktop/src/renderer/components/composer/ComposerInput.tsx`
- `apps/desktop/src/renderer/components/composer/ComposerPalette.tsx`
- `apps/desktop/src/renderer/components/composer/ModelPicker.tsx`
- `apps/desktop/src/renderer/components/right-panel/context/ContextEntryList.tsx`
- `apps/desktop/src/renderer/components/settings/SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/components/settings/dialogs/ImageGenerationSettingsDialog.tsx`
- `apps/desktop/src/renderer/components/settings/models/TemplateCatalogPage.tsx`
- `apps/desktop/src/renderer/components/settings/sections/shared.ts`
- `apps/desktop/src/renderer/components/settings/service-row.tsx`
- `apps/desktop/src/renderer/components/space/roster/FormField.tsx`
- `apps/desktop/src/renderer/components/workspace/WorkspaceChromeControls.tsx`
- `apps/web/src/styles/list.css`
- `apps/web/src/styles/session.css`
- `scripts/check-frontend-theme-colors.mjs`
- `scripts/test/frontend-design-tokens.test.mjs`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2026-12/20261220-2120-text-contrast-tiers.md`
