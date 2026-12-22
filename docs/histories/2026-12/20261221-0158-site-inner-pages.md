## [2026-12-21 01:58] | Task: 官网文档、博客、更新日志三处内页的可用性改进

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> （V8 合并之后）那继续吧，看看其他的地方要怎么修改呢？文档，博客。更新日志
>
> （随后回答两处取舍）长代码块：折叠，默认露前 30 行；博客列表封面：保持现状。

### 🛠 Changes Overview

**Scope:** `apps/site`

**Key Actions:**

- **文档搜索**：构建时把每篇文档按小节拆成纯文本索引（`/docs/search-index.json`，31 篇、约 87KB、gzip 32KB），第一次打开搜索框才下载。目录顶上的「搜索文档」入口，或按 `/`、Ctrl/⌘K 打开；多个词都要出现，标题命中排前，结果直达小节锚点，文档本身已经命中时不再为它没有标题的开头段多出一条；上下键、Enter、Esc。没有新增依赖。
- **文档图注**：图后面紧跟的整段斜体是手写图注，构建时收进 `figcaption`。之前 alt 生成一条图注、下面又一段斜体，每张截图两条说明。
- **文档占位**：`bash-complete.png` 用渲染进程演示数据（`background-tasks`）补上；Browser Use 那张没有对应场景，正文去掉「待补实拍 · 30」占位框，只留文字，缺图继续记在 `SCREENSHOTS.md`。
- **表格**：外包一层 `.table-wrap`，表格撑满正文宽度，放不下时外层滚动。原文里手写的 HTML 表格没有外层，CSS 退回「表格自己滚动」。
- **博客文章目录**：h2 加 h3 不少于 3 个的文章带目录（11 篇里 9 篇）。1280px 以上挂在正文右侧吸顶并跟随滚动，放不下时是正文上方可展开的一行。滚动高亮抽成 `scripts/toc-spy.ts`，文档和博客共用。
- **博客代码块**：围栏语言名统一成小写，`Plain` 当作 `text`。之前 `TypeScript`、`JavaScript`、`JSON`、`Go` 这 13 块因为大小写不对，整块没有语法高亮。Markdown 代码块和带整句中文长行的代码块自动换行、不显示行号（全站 5 块）。
- **长代码块折叠**（作者选了做）：超过 80 行的代码块先露 30 行，卡片底部一条按钮「展开全部 N 行」/「收起」。构建时整块输出、按钮隐藏，脚本加载后才折起来；已经在 `<details>` 里的不再折一层。现在全站命中 2 块，其中一块（104 行）本来就在作者写的 `<details>` 里，实际折起来的是 1 块（86 行）。
- **构建带 `--force`**：长代码块折叠推上去后，PR 的 Netlify 预览里脚本和样式是新的，正文 HTML 还是旧的（没有 `code-long`）。原因是 Astro 缓存渲染好的 Markdown，只改插件文件不会让缓存失效，而 Netlify 留着上一次构建的 `node_modules/.astro/`。本地复现后把 `apps/site` 的 `build` 改成 `astro build --force`。
- **博客其他**：手机上文章头部的角色从 240px 缩到 132px、贴右下角；列表封面上的日期带上年份。
- **更新日志**：每次发布是一个 `details`，收起时是标题加各类条数，最新一次默认展开。「展开明细 / 收起明细」一次管所有发布；选了分类时全部展开，回到「全部」恢复原样；从节奏线、首页或锚点跳过来时连同那次发布一起展开。默认页面高度从约 12900px 降到约 3200px。

### 🧠 Design Intent (Why)

- 三处内页的版式在 V8 里已经换过，这一轮只看「找不找得到、读不读得下去」：文档没有搜索，博客长文没有目录，更新日志一个月 173 条全部铺开。
- 搜索不引入搜索库：文档只有 31 篇，子串查找对中文不需要分词，索引小到可以整份下载。结果按小节给，是因为文档单篇不长但小节标题很具体（「何时压缩」「失败、停止与权限」），直达比落到页首有用。
- 图注选「手写的那段」而不是 alt：手写图注是作者给读者看的那句话（常带「示例数据」），alt 是给读屏的描述。只在「紧跟在单图段落后面、整段斜体」时合并，别处的斜体段落不动，不改原文。
- 代码块换行只给「放的是一段话」的块：普通代码和目录树折行后更难读。判断条件写死在构建插件里（语言是 Markdown，或某一行超过 100 列且至少 20 个汉字），不看作者有没有标对语言——有一段中文提示词标成了 Go。
- 更新日志不改成分页或只留最近几次：读者有两种用法，扫一眼最近发了什么（标题加条数就够），和找某一类改动（选分类后直接全部展开）。月份折叠保留，是另一层。
- 长代码块的折叠放在脚本里而不是构建时裁掉：没有脚本、打印、复制都要拿到全部代码。门槛取 80 行而不是更低，是因为露 30 行时，40 到 60 行的块只藏了一小半，多点一次不值。被裁掉的部分仍然能被页内查找找到，所以监听代码区的滚动，一旦被滚进来就展开，并让页面跟过去。
- 博客列表的封面问过作者，保持现状（有配图的放正文示意图），不换成角色加关键词。
- 按钮叫「展开明细」而不是「全部展开」：它不动月份的折叠，叫「全部」会让人以为更早的月份也会打开。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在 Linux 的无头 Chrome 上验过（各宽度溢出、搜索 / 目录 / 折叠的交互、没有脚本时的表现）。没在 Safari、Firefox 和真实手机上看过；没用读屏软件试过搜索弹窗。搜索排序只用几个词抽查过，没有系统评估。长代码块「页内查找时自动展开」只用脚本改滚动位置模拟过，没有在真实浏览器里按 Ctrl/⌘F 试。
- **遗留**（已登记到 tech-debt-tracker）：
  - Browser Use 文档缺一张网页任务的截图，要接真实的 Chrome 扩展才能拍。
  - 这一轮新加的发布标题里有 3 个字不在标题字体子集里，已经重新生成子集收进去；以后发布记录每次更新都可能再出现（缺的字走分片，显示正常），跑一次 `pnpm build && pnpm fonts` 即可。

### 📁 Files Modified

- `apps/site/src/lib/docs-search.ts`、`apps/site/src/pages/docs/search-index.json.ts`、`apps/site/src/scripts/docs-search.ts`、`apps/site/src/components/DocsSearch.astro`
- `apps/site/src/lib/markdown/prose-plugins.mjs`、`apps/site/src/lib/markdown/code-language.mjs`、`apps/site/astro.config.mjs`、`apps/site/package.json`
- `apps/site/src/layouts/DocsLayout.astro`、`apps/site/src/pages/blog/[...slug].astro`、`apps/site/src/pages/blog/index.astro`、`apps/site/src/scripts/toc-spy.ts`、`apps/site/src/scripts/code-fold.ts`
- `apps/site/src/pages/updates/index.astro`、`apps/site/src/components/updates/UpdateTimeline.astro`
- `apps/site/src/styles/docs.css`、`apps/site/src/styles/blog-article.css`、`apps/site/src/styles/updates.css`
- `apps/site/src/content/docs/bash.md`、`apps/site/src/content/docs/browser.md`、`apps/site/src/assets/screenshots/docs/bash-complete.png`、`apps/site/src/lib/screenshots.json`
- `apps/site/src/lib/test/docs-search.test.ts`、`apps/site/src/lib/test/markdown-plugins.test.ts`
- `apps/site/DESIGN.md`、`apps/site/SCREENSHOTS.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`
- `apps/site/src/assets/fonts/`（标题字体子集重新生成）、`apps/site/src/styles/fonts.css`
