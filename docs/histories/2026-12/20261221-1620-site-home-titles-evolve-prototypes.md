## [2026-12-21 16:20] | Task: 官网首页：区块标题改正式、加「后台任务」页签、舞台去掉两个插件，「Harness 自进化的流程」出四版原型

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 关于首页的这个插件展示，有一些展示可以去掉：看图插件，Browser Use 插件。
>
> 执行轨迹和压缩重复，图片层面是一致的，你看看压缩要不要选择一下消息流里面的样式。
>
> 你这些标题我很讨厌，什么「他怎么改自己的」？……你看看 Claude Code，人家这个标题怎么取的？这个不像个标题啊。
>
> 关于「他怎么改自己的」这一步，我们是否可以在动画和展示层面做得更加炫酷一点？你现在的展示太平淡了……你可以给我出几版方案。
>
> 我感觉后台任务展示这个是不是也不错。
>
> （随后选定）标题用短陈述式；压缩用消息流里「压缩中」的画面；自进化那一屏四个方向都要看。

### 🛠 Changes Overview

**Scope:** `apps/site`

**Key Actions:**

- **区块标题**：「它怎么改自己」→「Harness 自进化的流程」，「和别的 Agent 有什么不同」→「ActSpace 有何不同」，「事情大了，几个 Agent 一起做」→「用 Space 协调多个 Agent」，「全程看得见，要用的都有」→「每一步都可观测」。页签里的标题和四条事实的标题一起改成名词短语（「上下文自动压缩」「可修改范围」这类）。页签「外面的消息」改叫「外部消息」。
- **「每一步都可观测」加一个页签「后台任务」**（七个变八个）：右栏的后台任务详情，命令、目录、沙盒、用时和输出。新截图 `home/background-tasks.png`。
- **「压缩」换图**：原来是执行轨迹里的压缩记录，和旁边的「执行轨迹」看起来是同一张；换成消息流里正在压缩的画面（精灵把旧消息推成一条）。
- **首屏舞台**：去掉「看图」和「Browser Use」，16 个变 14 个。
- **八个页签的窄屏排法**：900px 以下 4 + 4；480px 以下四列不等宽，「Harness 统计」不折行。
- **「Harness 自进化的流程」的四版原型**，放在 `/preview/evolve/a/`–`d/`，不进站点地图，页面带 `noindex`；首页上这一屏暂时没动：
  - A 闭环：四步围成一圈，中间是 Agent 和 Harness 版本；一条修改转完一圈，批准后流进中间，v12 变 v13，再回到「发现」开始第二轮。
  - B 流水线：这一屏钉在视口里，往下滚时一条修改从会话记录走到生效，每一站的内容跟着滚动量长出来。
  - C 改前改后：同一个任务做两遍，左边一次 `pnpm test` 的 2,140 行输出把上下文冲到 97% 被迫压缩，中间是这条修改的四步，右边输出只留 100 行，上下文停在 44%。
  - D 一夜之间：深色面板加一只钟，03:00 到 03:27 它自己做完发现、修改、评估；钟走到 09:12 面板亮起来，停在「批准」上等人点。

### 🧠 Design Intent (Why)

- 标题的问题不在哪一个词，在语体：问句和聊天式短句放在官网的大标题位置上不像标题。改成名词短语或短陈述，并把这条写进 `apps/site/DESIGN.md`，以后新加区块照这个来。
- 「压缩」和「执行轨迹」用的是同一个界面的两个状态，并排放等于同一张图出现两次。消息流里的压缩画面是另一个界面，而且只有 ActSpace 这么画。
- 自进化那一屏先出原型再定：四个方向讲的重点不一样（循环、过程、效果、不用你盯着），只看文字描述选不出来。原型用同一条示例修改和同一组数字，比的只是讲法。
- 原型和首页分开放，是为了不在没定方向的时候动首页现有的那一屏；选定以后其余三版整块删掉，不留开关。

### 📁 Files Modified

- `apps/site/src/lib/home-features.ts`、`apps/site/src/components/home/{EvolveLoop,Difference,Team,Features,PluginStage,TabShowcase}.astro`、`apps/site/src/pages/index.astro`
- `apps/site/src/scripts/{home-stage,home-loop,home-tabs}.ts`、`apps/site/src/styles/{home,plugin-stage}.css`
- `apps/site/src/assets/screenshots/home/{compaction,background-tasks}.png`、标题字体子集
- 原型：`apps/site/src/pages/preview/evolve/[variant].astro`、`apps/site/src/components/preview/evolve/*`、`apps/site/src/lib/evolve-lab.ts`、`apps/site/src/scripts/evolve-lab.ts`、`apps/site/src/styles/evolve-lab.css`
- 文档：`apps/site/DESIGN.md`、`apps/site/SCREENSHOTS.md`、`apps/site/PRODUCT.md`、`docs/releases/feature-release-notes.md`、`docs/exec-plans/tech-debt-tracker.md`

### ✅ Verification

- `apps/site`：`pnpm check`、`pnpm test`（58 项）、`pnpm build`（54 页）、`pnpm fonts:check`；根目录 `pnpm lint`、`pnpm check:docs`。
- 首页在 320、360、390、600、820、1440 宽度下逐个页签截图，横向溢出为 0；八个页签的页签栏在手机上两行排满。
- 四版原型：1440×900 下按时间点（B 按滚动位置）截图看每个阶段，390 和 820 宽度看收成单列的样子，横向溢出和控制台报错都是 0；「减少动态效果」下 A、C 直接停在最后的状态，B 六站摊开，D 停在等批准。各录了一段录像。
- 没验的：只在 Linux 的无头 Chrome 上看过，Safari、Firefox 和真实手机没看；原型没做无脚本时的版式。
