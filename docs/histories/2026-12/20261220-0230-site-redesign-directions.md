## [2026-12-20 02:30] | Task: 官网改版 V8：第一轮三个方向被否，第二轮照参照做整页候选

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 我本地运行了这个官网，写的很一般，我不是很喜欢，但是信息是全面的。我想要官网变得更好。
>
> 看过调研后的答复：文字、排版、视觉风格都不满意，也说不清，先要一份逐屏评审；这次可以换风格，先出 2–3 个新方向的首屏来挑；没有参照网站，找几个同类产品的官网给我挑。
>
> 看过三个方向和六个参照网站后的答复：方向「都丑的要死，太难看」；参照网站选 Claude Code。

### 🛠 Changes Overview

第一轮（已被否，代码已删）：

- 三个候选首屏：A 六根横条、B 一张 diff、C 常见样子，各一个页面和配套字体子集。

第二轮（现在仓库里的）：

- 新增候选 D「暖白」：`apps/site/src/pages/preview/warm.astro` 和 `apps/site/src/styles/preview-warm.css`，首页整页。首屏右边和第二屏左边的产品窗口是按真实界面用 HTML 画的（示例数据），其余各屏用真实截图。
- 新增 `apps/site/public/fonts/preview/noto-serif-sc-600-warm.woff2`：Noto Serif SC SemiBold 的子集，只含首页标题用到的字（37 KB，OFL 许可）。
- 删除 `yao.astro`、`review.astro`、`usual.astro` 和它们的 5 个字体文件；`preview/index.astro` 只列候选 D。

两轮都保留的：

- `apps/site/PRODUCT.md`：只记产品事实，给设计当依据。
- `astro.config.mjs`：`/preview/` 下的页面不进站点地图；候选页带 `noindex`。
- `docs/design-docs/site-v8/README.md`（现行首页的问题、两轮的经过、候选 D 的做法）和执行计划 `docs/exec-plans/active/20261220-site-redesign-v8.md`。

### 🧠 Design Intent (Why)

第一轮按 `impeccable` 的流程出方向：列七个读者熟悉的视觉体系，由它掷出做哪一个，再加 Agent 自己排第一的和品类的标准做法。想法是避开 2026-11-10 那次「Agent 凭口味出六个方向全被否」。结果三个还是全被否了。

问题出在顺序上。用户说不清想要什么，这时候让他在概念方向里挑没有用；同一轮顺带给的六个参照网站，他一眼就选了一个。所以第二轮不再出方向，照他选的参照（Claude Code 官网）的路子做：暖白底、衬线大标题、左边一句话右边演示、每屏一件事。

第一轮评审把「暖米白底加衬线标题」列成现行首页的头号问题，理由是两个 skill 都说这是生成式页面最常见的长相。用户选的参照正是这个长相，说明现行首页的问题在做工（字小、灰、每屏塞得满、模板重复），不在路子。设计文档里那一条已经改掉。

这次直接做了整页，没有只做首屏：用户前两次都说要看实际的东西才能决定，而参照的好看有一半在各屏之间的节奏上，首屏看不出来。

首屏的产品窗口用 HTML 画，不用截图：截图缩到首屏那么大，字小到看不清，参照网站自己也是画的。数据和真实截图里的示例一致，图下面写明是示意。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只用 Linux 上的 Chrome 看过构建产物（1920、1440、1280、1100、900、390 六个宽度）；用户机器上正文用的是系统字体（macOS 是 PingFang SC），和截图里的 Noto Sans CJK 粗细略有不同。没在 Safari 和真实手机上看过。
- **遗留**：
  - 候选 D 还是一个单页文件，没有拆成组件，也没有替换正式首页；文档页、博客、更新日志、开发计划和 `apps/site/DESIGN.md` 都没有动。
  - 标题字体只含首页用到的字。铺到其他页面之前要换成完整字体的分片，否则没收进子集的字会退回系统衬线。结尾那条「最新更新」的标题每次发版都变，也受这一条影响。
  - 各节文字没有逐句用 `humanizer-zh` 过一遍。
  - 现行首页的评审是单会话做的，没有按 `impeccable critique` 跑双评审。
  - `impeccable context` 提示 `apps/site/DESIGN.md` 里有一个指向已不存在路径的引用，没有查；`DESIGN.md` 重写时一起处理。
  - 截图时发现：Puppeteer 带 `clip` 或 `fullPage` 截图会让页面上的 CSS 动画重新开始，拍到的是动画第一帧。拍带入场动画的页面要加 `captureBeyondViewport: false`，或者先开「减少动态效果」。

### 📁 Files Modified

- `apps/site/PRODUCT.md`
- `apps/site/src/pages/preview/`（`index.astro`、`warm.astro`）、`apps/site/src/components/preview/PreviewHead.astro`
- `apps/site/src/styles/preview-warm.css`
- `apps/site/public/fonts/preview/noto-serif-sc-600-warm.woff2`
- `apps/site/astro.config.mjs`
- `docs/design-docs/site-v8/README.md`、`docs/design-docs/index.md`
- `docs/exec-plans/active/20261220-site-redesign-v8.md`、`docs/exec-plans/README.md`
