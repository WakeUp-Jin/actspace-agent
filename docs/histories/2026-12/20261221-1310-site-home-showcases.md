## [2026-12-21 13:10] | Task: 官网首页：页签换成更有看头的画面、加动效、首屏插件加多

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 现在首页的这几个 tab 不够经典。应该选一些 actspace 当中比较酷炫、比较好看的地方……上下文选得很好，执行轨迹也选得很好。审批读写文件、review skill，我觉得都一般。子 Agent 选得很好，模型一般，用量选得很好。看看还有没有什么其他的，比如在 space 的情况下，不是也有很多不错的吗？还有 Harness 自进化都有啊，包括服务器的持久化运行。
>
> 那这个「它怎么改自己」动画可不可以做得更好一点？我感觉现在首页少了一些动画。
>
> 还有首页的这个「工具、行为、上下文都是插件」……有没有觉得有点单调？应该还可以添加更多的插件进来。
>
> （先讨论方案，随后选定）两组都做成大图页签；新加 Harness 统计、Space 看板、外面来的消息、服务器加手机、压缩、Agent 自己加工具；动效做「四步自己播一遍」「页签切换过渡」「区块进场」；首屏舞台加到 16 个左右的插件，结尾长出一个 Agent 加的插件。

### 🛠 Changes Overview

**Scope:** `apps/site`

**Key Actions:**

- **两组大图页签**：抽出 `TabShowcase.astro`，「几个 Agent 一起做」从三张并排的小图改成五个页签（Agent 名册、Space、看板、外面的消息、服务器），「全程看得见，要用的都有」从九个页签换成七个（上下文、执行轨迹、压缩、子 Agent、加工具、Harness 统计、用量）。审批、读写文件、Review、Skills、模型收进下面的「还有」一行，只列名字、链到文档。
- **六张新截图**：看板、外面的消息、压缩、加工具、Harness 统计五张来自桌面端的浏览器演示模式（示例数据）；手机上点审批那张是手机网页端的真实画面，连的是本机起的真实 Host，模型换成一个按脚本回复的假模型服务。拍法都记在 `SCREENSHOTS.md`。`home/approval.png` 没有地方用了，删掉。
- **「服务器」一张是合成的**：桌面端的服务器设置整张摆在左下，右边叠手机截图，手机只露上半截。窗口宽度同时受底板高度限制，上下排版时不会高出底板。
- **首屏舞台**：插件从 10 个加到 16 个（新加搜索代码、联网搜索、看图、待办、后台任务、规则），右下角一行「内置插件还有 60 多个」。演示里多了三处看得见的变化：待办卡（做完一项划一项）、一行 Searched files、上下文事件里的规则。任务做完后，工具一列末尾出现虚线的「精简 bash 输出 · 待批准」，点它跳到「它怎么改自己」。这个任务用不到的四个插件默认关着，开关不重跑。
- **动效**：
  - 「它怎么改自己」滚到时自己从第一步播到第四步，停在「你决定」，不循环（`scripts/home-loop.ts`）。点任何一步或用键盘换步就停，内容立刻显示完整；1080px 以下只播第一步的进场。
  - 页签切换时图淡入上移；页面刚打开的第一张不播。
  - 区块第一次进视口时淡入一次（`scripts/home-reveal.ts`），对照表一行一行出现。
  - 开了「减少动态效果」都不动；脚本没跑时内容照常显示。
- **窄屏页签栏**：七个排成 4 + 3，五个排成 3 + 2，不让它自己折出落单的一个。
- **键盘**：页签加了 Home / End。
- **没有脚本时**：两组大图页签的面板全部摊开，页签栏收起。

### 🧠 Design Intent (Why)

- 页签放什么，标准改成「这张图一眼看得出 ActSpace 特别在哪」。审批、读写文件、Review、Skills、模型是每个 Agent 都有的，图再好看也说明不了差异，所以只留名字。
- 「几个 Agent 一起做」原来三张小图并排，每张只露一角，看不出在干什么。Space 里值得看的东西（看板、外面来的消息）都需要大图，所以和下面一屏用同一种版式，不再另做一套。
- 「外面的消息」第一次是带着右栏拍的，对话里的来信只占半张图，缩到首页上看不清是什么。重拍时收起右栏，让飞书、GitHub、邮件、Webhook 四条来信排在图的正中。
- 「压缩」没有用对话里的分隔线，也没有用输入框上方的上下文气泡：前者只有一条线，后者在示例数据下数字几乎是空的。执行轨迹里的压缩记录同时看得到压缩前的记录、触发原因和摘要。
- 手机那张坚持用真实画面而不是画一个示意：首页的约定是「示意只在首屏舞台和四步里用，其余都是真实截图」。假模型只决定回复的文字，界面、配对、审批卡都是真实的。
- 四步自动播放只播一遍、停在「你决定」：这一屏要讲的是「最后由你决定」，循环播放会让人来不及看，也会在读别处时一直在动。窄屏不自动换步，是因为那里四块界面高度不同，换步会把下面的内容顶来顶去。
- 首屏的插件没有把 Space 和 Harness 自进化画成插件：它们是后面两屏要讲的事，而且舞台演示的是「一个任务里用到哪些插件」。改成在结尾长出一个 Agent 提出的插件，把首屏和「它怎么改自己」接起来，两处用的是同一条示例修改。
- 进场动效的隐藏状态由脚本加（`html.reveal-on`），不写在默认样式里：脚本失败或被拦时，页面不能是空白的。

### Unverified & Leftovers（未验证与遗留）

- **验证过的**：`check`、`test`、`build`；首页在 1440、1280、1181、1180、1024、768、390 宽度下逐个页签截图看过，全站十个宽度无横向溢出、控制台无报错；带动效时按时间点截图看过四步自动播放、页签切换、对照表进场、舞台结尾的新插件；点一步后自动播放停下；键盘左右键和 Home / End；开「减少动态效果」时的终态；关掉脚本时的页面。
- **未验证**：动效只在 Linux 的无头 Chrome 上看过，没在 Safari、Firefox、真实手机和慢机器上看过；按时间点截图看不出掉帧。
- **遗留**（已登记到 tech-debt-tracker）：
  - 没有脚本时「它怎么改自己」只显示第一步。
  - 「内置插件还有 60 多个」里的数字是按插件目录条数手写的，目录变了不会自动跟着变。
  - 手机截图的拍图脚本没有进仓库，只写了步骤。
  - 「用量」一张还是文档页的旧截图。
  - 官网仍然没有手机网页端的使用文档。

### 📁 Files Modified

- `apps/site/src/components/home/TabShowcase.astro`（新）、`Team.astro`、`Features.astro`、`PluginStage.astro`、`Hero.astro`、`EvolveLoop.astro`、`EvolveDecision.astro`、`Difference.astro`、`Closing.astro`
- `apps/site/src/scripts/home-loop.ts`（新）、`home-reveal.ts`（新）、`home-tabs.ts`、`home-stage.ts`、`apps/site/src/pages/index.astro`
- `apps/site/src/styles/home.css`、`apps/site/src/styles/plugin-stage.css`
- `apps/site/src/lib/home-features.ts`、`apps/site/src/lib/test/home-features.test.ts`
- `apps/site/src/assets/screenshots/home/`：新增 `space-board.png`、`space-inbound.png`、`compaction.png`、`plugin-edit.png`、`harness-stats.png`、`phone-approval.png`，删除 `approval.png`；`apps/site/src/assets/screenshots/README.md`
- `apps/site/DESIGN.md`、`apps/site/SCREENSHOTS.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`
- `apps/site/src/assets/fonts/`（标题字体子集重新生成）、`apps/site/src/styles/fonts.css`
