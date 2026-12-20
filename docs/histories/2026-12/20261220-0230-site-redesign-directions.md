## [2026-12-20 02:30] | Task: 官网改版 V8：三个视觉方向的首屏候选

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 我本地运行了这个官网，写的很一般，我不是很喜欢，但是信息是全面的。我想要官网变得更好。
>
> 看过调研后的答复：文字、排版、视觉风格都不满意，也说不清，先要一份逐屏评审；这次可以换风格，先出 2–3 个新方向的首屏来挑；没有参照网站，找几个同类产品的官网给我挑。

### 🛠 Changes Overview

- 新增 `apps/site/PRODUCT.md`：只记产品事实（读者、定位、能力、品牌约定、手上有的证据），给设计当依据。
- 新增三个候选页和入口页，在 `apps/site/src/pages/preview/`：A 六根横条（`yao`）、B 一张 diff（`review`）、C 常见样子（`usual`）。各做了首屏和下一节的开头。
- 新增 `apps/site/public/fonts/preview/`：标题字体的子集（Noto Sans SC Black 只含标题那几个字，JetBrains Mono、Geist 只含 ASCII），都是 OFL 许可。
- `astro.config.mjs`：`/preview/` 下的页面不进站点地图；候选页带 `noindex`。
- 新增 `docs/design-docs/site-v8/README.md`（现行首页的问题、方向怎么来的、三个候选、参照网站）和执行计划 `docs/exec-plans/active/20261220-site-redesign-v8.md`。

### 🧠 Design Intent (Why)

上一轮（V7）视觉没动，用户看完还是不喜欢。2026-11-10 那次六个方向全被否，那六个都是 Agent 凭口味出的。这次按 `impeccable` 的流程：先列七个读者熟悉的视觉体系并排序，由它掷出做哪一个（掷到第 7 个，《易经》的卦），再和它发的六个外来方向比；另外保留 Agent 自己排第一的（diff）和品类的标准做法各一张，一共三张给用户选。

首屏说明从「读代码、跑命令、改文件……」换成具体的事：Harness 工程师每天凌晨三点读历史会话，改完和原来的版本做同一组题。事实出自 `home-features.ts` 的 `evolveSteps`。

候选页单独一个分支和 PR（base 是首页 V7 的分支），V7 可以先合。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只用 Linux 上的 Chrome 在 1440×900 和 390×844 看过构建产物；用户机器上正文用的是系统字体（macOS 是 PingFang SC），和截图里的 Noto Sans CJK 粗细略有不同。没在 Safari 和真实手机上看过。
- **遗留**：
  - 候选只有首屏和下一节的开头，其余各节、文档页、博客、更新日志、开发计划都没有做。
  - 现行首页的评审是单会话做的，没有按 `impeccable critique` 跑双评审，也没有存它的快照。
  - `impeccable context` 提示 `apps/site/DESIGN.md` 里有一个指向已不存在路径的引用，没有查；选定方向后 `DESIGN.md` 要重写，到时一起处理。
  - 截图时发现：Puppeteer 带 `clip` 或 `fullPage` 截图会让页面上的 CSS 动画重新开始，拍到的是动画第一帧。拍带入场动画的页面要加 `captureBeyondViewport: false`，或者先开「减少动态效果」。

### 📁 Files Modified

- `apps/site/PRODUCT.md`
- `apps/site/src/pages/preview/`（`index.astro`、`yao.astro`、`review.astro`、`usual.astro`）、`apps/site/src/components/preview/PreviewHead.astro`
- `apps/site/public/fonts/preview/`（5 个 woff2）
- `apps/site/astro.config.mjs`
- `docs/design-docs/site-v8/README.md`、`docs/design-docs/index.md`
- `docs/exec-plans/active/20261220-site-redesign-v8.md`、`docs/exec-plans/README.md`
