## [2026-12-20 02:30] | Task: 官网改版 V8：第一轮三个方向被否，第二轮照参照做整页候选，按用户意见改过一版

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
>
> 看过候选 D 后的答复：方向是对的，还行。首屏旁边的窗口，还是现在首页那块更好，能突出插件化的理念，新的没有突出出来。首页里「我们的想法」有点多余。「它怎么改自己」可以再丰富一些。下面「该有的都有」那一块可以再多几个点。
>
> 看过改过的候选 D 后的答复：描述可以精简一点，标题旁边的一大段话不行；逛这种网页，能用图的就不要用文字，能用文字的就要多精简。新增的「写代码」部分也可以像「全程看得见」那样做成 tab 栏，更直观。「我们的想法」写成一篇博客。
>
> 看过第三版后的答复：「全程看得见」和「写代码要用的」展现形式、交互形式都一样，放两行有点多余，是不是可以合并成一个，或者有没有更好的交互方式。博客草稿先留着。

### 🛠 Changes Overview

第一轮（已被否，代码已删）：

- 三个候选首屏：A 六根横条、B 一张 diff、C 常见样子，各一个页面和配套字体子集。

第二轮（现在仓库里的）：

- 新增候选 D「暖白」：`apps/site/src/pages/preview/warm.astro` 和 `apps/site/src/styles/preview-warm.css`，首页整页。首屏和「它怎么改自己」里的界面是按真实界面用 HTML 画的（示例数据），其余各屏用真实截图。
- 新增 `apps/site/public/fonts/preview/noto-serif-sc-600-warm.woff2`：Noto Serif SC SemiBold 的子集，只含首页标题用到的字（约 30 KB，OFL 许可）。
- 删除 `yao.astro`、`review.astro`、`usual.astro` 和它们的 5 个字体文件；`preview/index.astro` 只列候选 D。

用户看过候选 D 之后改的：

- 首屏换回现行首页的插件舞台。舞台从 `Hero.astro` 抽成 `components/home/PluginStage.astro`，样式从 `home.css` 抽到 `styles/plugin-stage.css`，现行首页和候选页共用。候选页的标题和说明挪到舞台上面。
- 删掉「我们的想法」。
- 「它怎么改自己」：四步做成可以点的步骤，每步一块界面（发现的问题、diff、逐题评估、修改详情），下面加四条补充和一句安全边界。
- 基础功能从 8 项加到 12 项。
- 舞台里的分组名和窗口小标题从 `h6`、`h5` 改成 `div`；窗口底部状态栏不再竖着折行。这两处现行首页也跟着变，样子不变。

用户看过第二版之后改的：

- 全页文字压短：首屏说明改成两句，四步、四条补充、逐项对照、各屏说明都各压成一句或一个短语。
- 「写代码要用的，都有」从 12 格文字改成 6 个带截图的页签，另外 8 项只列名字。
- 新增博客草稿 `apps/site/src/content/blog/why-a-self-improving-harness.md`（`draft: true`，不发布）。

用户看过第三版之后改的：

- 「全程看得见，管得住」和「写代码要用的，都有」合成一节「全程看得见，要用的都有」：九个页签放在一条栏里，过程三个、功能六个，中间一道分隔线；920px 以下排成三列。页面从八屏变成七屏。
- 标题字体子集按新标题重新生成。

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

候选 D 第一版的首屏画的是一条等批准的修改，想法是一眼看到「自我改进」。用户更想要现行首页的插件舞台：自我改进改的就是插件，先让人看到「工具、行为、上下文都是可以开关的插件」，后面讲改自己才有落脚的地方。舞台要 1100px 以上才摆得开，放不进右半边，所以标题和说明挪到上面，舞台通栏；原来那块修改详情挪到「它怎么改自己」的第四步。舞台抽成组件共用而不是复制一份，是因为定稿后两边本来就要合成一处。

「它怎么改自己」原来是一张待审列表加四段文字，读完还是不知道一条修改长什么样。改成跟着同一条示例修改（bash 输出太长）走四步，每一步看到的都是那一步的东西。数据用桌面端现成的示例数据，没有另编。

第二版为了把「它怎么改自己」讲清楚加了不少字，用户的反应是字太多。官网首页上读者是扫的，不是读的：一块界面示意比三句话管用，说不完的交给文档链接。所以第三版只删不加，基础功能也从十二段文字换成六张图。逐项对照的长句没有改 `home-features.ts`，因为现行首页还在用，候选页自己带一份短的，定稿时再合。

两组页签合成一节，是因为它们本来就是同一种东西：点一下换一张图、配一句话。用户问有没有更好的交互方式，想过左侧竖排列表和自动轮播，都没有用。竖排列表和「它怎么改自己」撞版式，九条说明同时露出来又回到字多的老问题；自动轮播会在人看的时候把内容换掉。最后只是把两条栏并成一条，中间加一道分隔线，让人看得出前三个讲过程、后六个讲功能。

博客那篇只写成草稿：博客栏目保留的是作者自己的文章，这篇是按首页五条主张扩写的，发不发、怎么改由作者定。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只用 Linux 上的 Chrome 看过构建产物（1920、1440、1280、1181、1180、1100、900、640、390、360 十个宽度）；用户机器上正文用的是系统字体（macOS 是 PingFang SC），和截图里的 Noto Sans CJK 粗细略有不同。没在 Safari 和真实手机上看过。
- **遗留**：
  - 候选 D 还是一个单页文件，没有拆成组件，也没有替换正式首页；文档页、博客、更新日志、开发计划和 `apps/site/DESIGN.md` 都没有动。
  - 标题字体只含首页用到的字。铺到其他页面之前要换成完整字体的分片，否则没收进子集的字会退回系统衬线。结尾那条「最新更新」的标题每次发版都变，也受这一条影响。
  - 各节文字没有逐句用 `humanizer-zh` 过一遍。
  - 博客草稿没有发布，等作者读过；封面暂时借用了 `agent-skill-system.svg`。`home-features.ts` 里的 `beliefs` 现行首页还在用。
  - 候选页的短文案（逐项对照、页签）写在 `warm.astro` 里，定稿时并进 `home-features.ts`。
  - 基础功能的六张截图是文档页现成的，不是用示例数据新拍的，风格比首页其他截图旧一些。
  - 1180px 以下舞台是纵向的，插件排在窗口下面，首屏里看不到插件；现行首页也是这样。
  - 抽舞台之后现行首页只对比了首屏（1440、1280、1000、390 四个宽度逐像素一致），首屏以下没有动，也没有对比。
  - 现行首页的评审是单会话做的，没有按 `impeccable critique` 跑双评审。
  - `impeccable context` 提示 `apps/site/DESIGN.md` 里有一个指向已不存在路径的引用，没有查；`DESIGN.md` 重写时一起处理。
  - 截图时发现：Puppeteer 带 `clip` 或 `fullPage` 截图会让页面上的 CSS 动画重新开始，拍到的是动画第一帧。拍带入场动画的页面要加 `captureBeyondViewport: false`，或者先开「减少动态效果」。
  - 核对字体子集有没有缺字，不能用 `document.fonts.check`：字体没写 unicode-range 时它总是返回 true。要用 fontTools 读子集的 cmap。

### 📁 Files Modified

- `apps/site/PRODUCT.md`
- `apps/site/src/pages/preview/`（`index.astro`、`warm.astro`）、`apps/site/src/components/preview/PreviewHead.astro`
- `apps/site/src/styles/preview-warm.css`
- `apps/site/src/components/home/PluginStage.astro`（新增）、`apps/site/src/components/home/Hero.astro`、`apps/site/src/styles/plugin-stage.css`（新增）、`apps/site/src/styles/home.css`
- `apps/site/DESIGN.md`（只改了首屏那一条里的文件路径）
- `apps/site/src/content/blog/why-a-self-improving-harness.md`（新增，草稿）
- `apps/site/public/fonts/preview/noto-serif-sc-600-warm.woff2`
- `apps/site/astro.config.mjs`
- `docs/design-docs/site-v8/README.md`、`docs/design-docs/index.md`
- `docs/exec-plans/active/20261220-site-redesign-v8.md`、`docs/exec-plans/README.md`
