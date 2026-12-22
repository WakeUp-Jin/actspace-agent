## [2026-12-22 14:10] | Task: 官网更新日志：每次发布收起时的样子出四版原型，等用户选

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 其他的都差不多了，就这个更新日志这里看起来很奇怪：收拢的地方是小的，里面那么大一个标题。我看看应该要改一下，应该怎么改比较好一点？多给我几个版本吧，我看看。

### 🛠 Changes Overview

**Scope:** `apps/site/src/pages/preview/updates/`、`apps/site/src/components/preview/updates/`、`apps/site/src/styles/updates-lab.css`、`apps/site/src/scripts/updates.ts`、`apps/site/src/pages/updates/index.astro`

**Key Actions:**

- **正式的 `/updates/` 页外观没动。**只把页面里那段内联脚本原样挪到 `src/scripts/updates.ts`（`initializeUpdates()`），原型页和正式页用同一份，筛选、「展开明细」、锚点跳转在原型上都是真的。
- **四版原型 `/preview/updates/a/`–`d/`**，顶上有一条切换栏，可以在「现在的」和四版之间来回点：
  - **A 标题降一号**：结构不变，标题从 20px 粗体降到 16.5px，收起时最多两行。
  - **B 一行一条**：收起时每次发布只占一行，标题放不下就省略，条数只留圆点和数字收到右边；展开后标题完整显示。700px 以下改成最多两行，条数回到标题下面。
  - **C 日期当标题**：日期是这一条的标题，原来那句长标题降成一段正文字号的摘要，收起时最多两行；左边不再单列日期。
  - **D 收起时带预览**：标题最多两行，下面先露两条内容，再写「展开全部 N 条」。筛了分类以后，预览和条数只算那一类。
- **「最新」标记挪到日期旁边。**A、B、D 的标题收起时会省略，标记跟在标题后面会被一起截掉。
- 原型页带 `noindex`，`/preview/` 本来就不进站点地图。

### 🧠 Design Intent (Why)

- **问题出在哪。**发布标题不是名字，是把当天几件事串起来的一句话，常常四五十个字。它用 20px 粗体排，折成三四行；收起时它下面只有一行 13px 的条数和一个小箭头。一块本该一眼扫过的目录行，被排成了文章标题的分量。
- **为什么给四版而不是直接改。**四版的取舍不一样：A 改得最少；B 最像目录、一屏能看十几次发布，但长标题看不全；C 承认「真正的标题是日期」，句子退成摘要；D 反过来把收起的一块做大，让它配得上标题。选哪个取决于这一页是拿来扫的还是拿来读的，这要用户定。
- **为什么做成能点的页面而不是只给截图。**收起和展开之间的跳变、筛选以后还对不对，截图看不出来。
- **原型是临时的。**选定以后把那一版并进 `UpdateTimeline.astro` 和 `updates.css`，原型页、`LabTimeline.astro`、`updates-lab.css` 和 `DESIGN.md` 里那一条整块删掉，不留开关。

### 📁 Files Modified

- `apps/site/src/scripts/updates.ts`（新增）、`apps/site/src/pages/updates/index.astro`
- `apps/site/src/pages/preview/updates/[variant].astro`、`apps/site/src/components/preview/updates/LabTimeline.astro`、`apps/site/src/styles/updates-lab.css`（新增，临时）
- `apps/site/DESIGN.md`

### ✅ Verification

- `apps/site`：`pnpm check` 0 错误、`pnpm test` 59 项通过、`pnpm build` 54 页、`pnpm fonts:check` 子集够用。
- Puppeteer 在 1440 和 390 两个宽度下对正式页和四版各跑一遍：载入时最新一条展开；「展开明细」102 条全开、再点全收；筛「修复」后只剩 56 次发布、别的分类的条数和预览都不显示；点收起的一条会打开；带 `#release-…` 打开会展开并滚到那一条；没有横向溢出，控制台没有报错。
