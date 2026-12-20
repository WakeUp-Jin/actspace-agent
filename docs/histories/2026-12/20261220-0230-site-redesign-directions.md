## [2026-12-20 02:30] | Task: 官网改版 V8：第一轮三个方向被否，第二轮照参照做整页候选，改了四版后铺到全站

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
>
> 看过第四版后的答复：我觉得可以，那么其他的是不是也可以考虑调整修改一下？PR 就开一个，在这个分支上不断提交就好，我只要审核一次。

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

用户认可第四版之后，铺到全站（下面几条里说的「现在仓库里的」候选页、候选字体和计划文件，这一步之后都不在了）：

- 首页：候选 D 搬到 `pages/index.astro`，拆成 `components/home/` 下的 `Hero`、`Platforms`、`EvolveLoop`、`EvolveDecision`、`Difference`、`Team`、`Features`、`Closing`；文案和示例数据并进 `lib/home-features.ts`，测试跟着重写。页签的键盘操作抽成 `scripts/home-tabs.ts`。旧首页的 `Essentials`、`Mark`、`FeatureShot`、`TodaySection`、`Everywhere`、`Beliefs`、`ClosingSection`、`scripts/home-focus.ts` 和候选页、`preview-warm.css` 都删了。
- 全站共用：`styles/tokens.css` 换成暖白这一套颜色；`styles/global.css` 重写（页头 68px、深色页脚、8px 圆角按钮、下划线链接、手机上的菜单）；`SiteHeader.astro`、`SiteFooter.astro` 重写；仓库和下载地址挪到 `lib/site-links.ts`。
- 标题字体改成两层：`scripts/heading-font.mjs` 从构建产物里找标题用字，生成 `src/assets/fonts/` 下两个子集和 `styles/fonts.css`；完整字体的 101 个分片放在 `public/fonts/heading/`，由页面底部的样式表按需加载。`package.json` 加 `fonts`、`fonts:check` 两个命令。
- 其余页面：文档（标题区去掉底板、h1 和 h2 用衬线、链接和行内代码改中性色）、博客列表、博客文章、更新日志、开发计划、404 都按新样子改。
- 推上去以后 CodeQL 对 `heading-font.mjs` 报了三条：用正则替换去标签（不完整的清理）、把网络上拿到的数据直接写进文件（两处）。去标签改成逐字扫；下载改成和仓库里其他下载脚本一样用 curl，只走 https、字体地址限定在 fonts.gstatic.com。第一次改成先下到临时目录再核对，CodeQL 又报了两条（先查文件再打开之间有空档；从文件里读出的地址拿去发请求），所以改成下载内容留在内存里，两个子集都确认是 woff2、不超过 1MB 之后才写进仓库，不经过临时文件。重新生成的两个子集和原来逐字节一致。
- 分享卡片 `public/brand/og-default.png` 按新样子重画，源稿是新增的 `pages/preview/og.astro`。
- `assets/screenshots/docs/subagent-running.png` 用桌面端示例数据重拍（旧图露出本机路径）。
- 检查程序报出来顺手修的：博客正文引用块去掉左边条；代码注释和行号的灰色加深到 4.5:1；蓝色博客封面（02）上的字从米白换成深蓝。
- 文档：`apps/site/DESIGN.md` 整份重写；`PRODUCT.md`、`SCREENSHOTS.md`、`docs/design-docs/site-v8/README.md`、`site-v7/README.md`、`docs/design-docs/index.md` 跟着改；执行计划完成，删除；遗留登记到 `docs/exec-plans/tech-debt-tracker.md`。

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

铺到全站时的几个取舍：

标题字体为什么做两层。候选阶段的子集只含首页的字，铺到文档和博客就不够了：文档 47 页、博客十几篇，以后还会加，每加一篇都要记得重新生成子集，忘了的话新标题里的字会退回系统宋体，一行标题里两种字体。反过来只用完整字体的分片，首页的标题要下载十几个分片（每个 30KB 上下），比一个 57KB 的子集慢。所以子集负责现在已有的标题，分片负责以后新写的字；两层用不同的字体名，分片的样式表放在页面底部加载，不挡首屏。实测首页只下载一个子集，文档和博客文章下载两个，都不碰分片。

衬线用在哪。各页 h1、首页的标题、文档和博客正文的 h2 用衬线；更新日志里每次发布的标题没有换，那一页有上百条，全换成衬线整页太重。h1 以外用衬线的元素要加 `data-serif`，生成脚本靠它找字。

紫色收窄。原来链接、行内代码、博客引用的左边条都是紫色，和候选 D「紫色只给正在起作用的东西」冲突。这些都换成墨色加细下划线或浅底。

只开一个 PR 是用户的要求。候选页原来单独开分支，是为了让首页 V7 先合；现在 V7 的视觉整个被换掉，分开合没有意义，所以把 main 合进来，后面的提交都在同一个分支上。

子 Agent 那张截图：`SCREENSHOTS.md` 早就标了它露出本机路径、建议重拍，只在文档页里时没有处理。放到首页的页签里就显眼了，所以用桌面端的 `subagent-trajectory` 示例场景重拍。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只用 Linux 上的 Chrome 看过构建产物（首页、文档、博客列表、博客文章、更新日志、开发计划、404 等十个页面，各十个宽度：1920、1440、1280、1181、1180、1100、900、640、390、360）。用户机器上正文用的是系统字体（macOS 是 PingFang SC），和截图里的 Noto Sans CJK 粗细略有不同。没在 Safari 和真实手机上看过。
  - 字体分片兜底只验证过一次：在构建后的更新日志页里往 h1 临时写三个子集里没有的字，浏览器去取了三个分片。现有页面没有一个标题用得到分片。
  - 重新生成子集要访问 fonts.googleapis.com，CI 里不跑，只在本机跑过。
- **遗留**（需要后续处理的已登记到 `docs/exec-plans/tech-debt-tracker.md`）：
  - 首页「要用的都有」里读写文件、Review、Skills、模型、用量五张截图是文档页现成的，不是示例数据拍的，界面比其他截图旧。
  - 1180px 以下舞台是纵向的，插件排在窗口下面，首屏里看不到插件。
  - 博客草稿 `why-a-self-improving-harness.md` 没有发布，等作者读过；封面暂时借用了 `agent-skill-system.svg`。
  - 各节文字没有逐句用 `humanizer-zh` 过一遍。
  - 结尾那条「最新更新」的标题每次发版都变，长短不定。
  - 首屏舞台里的窗口照着桌面端界面的颜色画，最浅的一档灰字（`#a3a19b`）对比度 2.6:1，和真实产品一致，没有改。
  - `public/brand/og-default.svg` 是很早的旧稿，页面不引用，没有删。
  - 改版前首页的评审是单会话做的，没有按 `impeccable critique` 跑双评审。
  - 截图时发现：Puppeteer 带 `clip` 或 `fullPage` 截图会让页面上的 CSS 动画重新开始，拍到的是动画第一帧。拍带入场动画的页面要加 `captureBeyondViewport: false`，或者先开「减少动态效果」。
  - 核对字体子集有没有缺字，不能用 `document.fonts.check`：字体没写 unicode-range 时它总是返回 true。要读子集的 cmap（`pnpm --filter @actspace/site fonts:check` 做的就是这件事的简化版：拿页面用字和生成时的清单比）。

### 📁 Files Modified

铺到全站之后：

- `apps/site/src/pages/index.astro`、`apps/site/src/components/home/`、`apps/site/src/lib/home-features.ts`、`apps/site/src/lib/test/home-features.test.ts`、`apps/site/src/scripts/home-tabs.ts`
- `apps/site/src/styles/`（`tokens.css`、`global.css`、`fonts.css`、`home.css`、`docs.css`、`blog.css`、`blog-article.css`、`updates.css`）
- `apps/site/src/components/SiteHeader.astro`、`SiteFooter.astro`、`apps/site/src/layouts/BaseLayout.astro`、`apps/site/src/lib/site-links.ts`
- `apps/site/scripts/heading-font.mjs`、`apps/site/src/assets/fonts/`、`apps/site/public/fonts/heading/`、`apps/site/package.json`
- `apps/site/src/pages/roadmap.astro`、`404.astro`、`preview/og.astro`；`apps/site/public/brand/og-default.png`
- `apps/site/src/lib/markdown/shiki-theme.mjs`、`apps/site/src/lib/blog-presentation.ts`、`apps/site/src/assets/screenshots/docs/subagent-running.png`
- `apps/site/DESIGN.md`、`PRODUCT.md`、`SCREENSHOTS.md`
- `docs/design-docs/site-v8/README.md`、`site-v7/README.md`、`docs/design-docs/index.md`、`docs/exec-plans/README.md`、`docs/exec-plans/tech-debt-tracker.md`
- 删除：候选页 `apps/site/src/pages/preview/{index,warm}.astro`、`components/preview/PreviewHead.astro`、`styles/preview-warm.css`、`public/fonts/preview/`、旧首页组件、`scripts/home-focus.ts`、`scripts/site-header.ts`、执行计划 `docs/exec-plans/active/20261220-site-redesign-v8.md`

候选阶段（其中候选页和候选字体后来已删）：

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
