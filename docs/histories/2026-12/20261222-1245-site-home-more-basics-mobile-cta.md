## [2026-12-22 12:45] | Task: 官网：「每一步都可观测」下面的 12 个名字收成一句话，手机上页头的按钮换成「快速开始」

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> （回答上一轮评审里留给用户定的三条）「每一步都可观测」一处有 8 个页签加 12 个「还有」：收。手机上页头的主要按钮是「下载」：换成「快速开始」。区块顺序那条：这个是什么意思，我没懂，为什么你推荐 A。

上一轮见 [20261222-1150-site-home-scroll-nav-critique.md](20261222-1150-site-home-scroll-nav-critique.md)。

### 🛠 Changes Overview

**Scope:** `apps/site`

**Key Actions:**

- **「还有」收成一句话。**页签下面原来是「还有」加 12 个带框的名字，各链到一篇文档。现在是一句「审批、读写文件、Bash、Review、Skills 等基础功能，在文档里查看」，只有「在文档里查看」一条链接，到文档首页。`moreBasics` 从「名字加文档 slug」改成只有名字。
- **手机上页头的实心按钮。**820px 以下从「下载」换成「快速开始」（`/docs/getting-started/`）；「下载桌面应用」挪进菜单，排在 GitHub 上面。宽屏不变。
- **区块顺序没动。**用户没看懂问题，这一轮只解释，等回答。

### 🧠 Design Intent (Why)

- **为什么收。**这一屏同时有 8 个页签、一条面板里的链接和 12 个带框的名字，带框的名字看起来和页签一样重要，读者分不出该先点哪个。基础功能是每个 Agent 都有的，点名就够，想看的人去文档目录找。
- **为什么留几个名字，不只写「更多功能见文档」。**读者在这里想确认的是「审批、Bash 这些有没有」，不点进去也该知道。
- **为什么按宽度换按钮，不探测设备。**820px 是页头已有的窄屏断点，导航在这个宽度收进菜单；再加一套设备判断，两个条件会对不上。桌面上把窗口拉窄的人也会看到「快速开始」，下载在菜单、首屏和页尾都还有。
- **两个按钮都在 HTML 里，用 CSS 显示其中一个**：不用脚本，没有脚本时也对；`display: none` 的那个读屏软件不会读到。

### 📁 Files Modified

- `apps/site/src/components/home/Features.astro`、`apps/site/src/lib/home-features.ts`、`apps/site/src/lib/test/home-features.test.ts`、`apps/site/src/styles/home.css`
- `apps/site/src/components/SiteHeader.astro`、`apps/site/src/styles/global.css`
- 文档：`apps/site/DESIGN.md`、`docs/releases/feature-release-notes.md`

### ✅ Verification

- `apps/site`：`pnpm check`、`pnpm test`（59 项）、`pnpm build`（50 页）；根目录 `pnpm lint`、`pnpm check:docs`。
- 页头：首页、文档首页、快速开始、博客、更新日志、开发计划，在 1440 到 320 共 10 个宽度下，页头里只显示一个实心按钮（821px 以上「下载」，820px 以下「快速开始」），页头里的东西不重叠，没有横向溢出，控制台没有报错。390px 下点「快速开始」到了快速开始那一页；菜单里有「下载桌面应用」和 GitHub。
- 「每一步都可观测」：1440 和 390 宽截图看过那句话；这一屏里的链接只剩面板里的一条和这一条。
- impeccable 检测器对首页跑了一次：0 条，提示还是上一轮已知的那几条（首屏示意窗口里按桌面端取的颜色）。
- 没验的：只在 Linux 的无头 Chrome 上看过，没在真实手机上点过。
