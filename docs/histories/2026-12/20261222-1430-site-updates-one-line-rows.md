## [2026-12-22 14:30] | Task: 官网更新日志：每次发布收起时改成一行一条，四版原型收掉

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 其他的都差不多了，就这个更新日志这里看起来很奇怪：收拢的地方是小的，里面那么大一个标题。我看看应该要改一下，应该怎么改比较好一点？多给我几个版本吧，我看看。

出了四版原型（见 [20261222-1410-site-updates-collapsed-row-prototypes.md](20261222-1410-site-updates-collapsed-row-prototypes.md)），用户选的是 B「一行一条」。

### 🛠 Changes Overview

**Scope:** `apps/site/src/components/updates/UpdateTimeline.astro`、`apps/site/src/styles/updates.css`；删掉 `apps/site/src/pages/preview/updates/`、`apps/site/src/components/preview/`、`apps/site/src/styles/updates-lab.css`

**Key Actions:**

- **收起时一次发布只占一行。**日期、标题、条数、箭头排成一行，52px 高（原来 95–153px）。标题 15.5px / 500，放不下就省略；展开后完整显示，600 17px，最宽 700px。
- **条数收到标题右边，只留色点和数字。**三类各占固定的一格，上下对齐成三列，顺序和筛选栏一致。名字留在 `title` 和读屏文本里（视觉上隐藏，不是删掉）。
- **「最新」跟在日期后面。**原来跟在标题后面，标题省略时会被一起截掉。
- **700px 以下**一行放不下几个字：标题最多两行，条数带上名字回到标题下面。
- **原型收掉。**原型页、`LabTimeline.astro`、`updates-lab.css` 和 `DESIGN.md` 里那一条都删了，构建回到 50 页。上一轮为原型抽出来的 `src/scripts/updates.ts` 留着，正式页在用。

### 🧠 Design Intent (Why)

- **为什么是一行。**这一页是拿来扫的：最近一个月 15 次发布，原来一屏看得到五六次，现在一屏十几次。标题是一句把当天几件事串起来的话，扫的时候只需要开头那几个词认出是哪一次，完整的内容本来就在展开后的明细里。
- **为什么条数不写名字。**一行里再放「新功能 3　改进 14　修复 1」会把标题挤掉二十来个字。筛选栏就在上面，三个色点和名字是对着的；再把三类固定成三列，位置本身也能认。和原型 B 不一样的就是这一处：原型里条数靠右挤在一起，不同的行对不齐。
- **为什么展开后的标题不回到 20px。**问题就出在标题比它管的内容重。展开后它下面是 15px 的明细，17px 粗体够分出层级。
- **代价。**长标题收起时看不全。1440 宽下最近 15 次里有 2 次被省略，701–820px 之间能到 5–11 次。这是选这一版时就知道的取舍；想看全要点开。
- **`:has()`。**展开时日期要跟着标题往下挪 6px 并加粗，用了 `.update-release:has(> .update-body[open])`。不支持的浏览器上日期只是高 6px、不加粗，内容不受影响。

### 📁 Files Modified

- `apps/site/src/components/updates/UpdateTimeline.astro`、`apps/site/src/styles/updates.css`
- 删除：`apps/site/src/pages/preview/updates/[variant].astro`、`apps/site/src/components/preview/updates/LabTimeline.astro`、`apps/site/src/styles/updates-lab.css`
- `apps/site/DESIGN.md`（「更新日志」一节）、`docs/releases/feature-release-notes.md`（12-21 那条里更新日志的一句）

### ✅ Verification

- `apps/site`：`pnpm check` 0 错误、`pnpm test` 59 项通过、`pnpm build` 50 页。
- Puppeteer 对构建产物在 1920、1440、1180、1024、820、701、700、390、320 九个宽度各跑一遍：载入时最新一条展开；「展开明细」102 条全开、再点全收；全收时最近一个月 15 行在 701px 以上都是 52px 高，条数不压住标题，「最新」不伸进内容列；筛「修复」后剩 56 次发布并全部展开，收起后别的分类的条数不显示，回到「全部」恢复筛选前的状态；点收起的一行会打开，焦点在标题行上按 Enter 会收起；带 `#release-…` 打开会展开所在月份和那一条并滚过去；全部展开时也没有横向溢出；控制台没有报错。
- impeccable 检测器对 `/updates/` 没有报出问题（它的悬停检查只覆盖了 235 个控件里的前 34 个）。
- 没验证的：只在无头 Chrome 上看过；读屏软件实际怎么念「3」前面那个隐藏的名字没试。
