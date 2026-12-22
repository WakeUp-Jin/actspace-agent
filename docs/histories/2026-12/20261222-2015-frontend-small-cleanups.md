## [2026-12-22 20:15] | Task: 试 jsdom 31.3，删没人用的旧别名变量，拼类名统一叫 cn，三处悬停显隐补上键盘聚焦

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> User questions responses: Question next_items_6: Selected option(s) jsdom31, c6, l3_c7, small_optional Question save_pr_pref: Selected option(s) no_save
>
> User questions responses: Question pr_split_6: Selected option(s) two_prs

这一份只记第一个 PR 里的两项。提问里的原话：

- `jsdom31`：「jsdom 27.4 → 31.3：在 Vitest 5 上试，对得上就开 PR，对不上就放着」。
- `small_optional`：「审计里剩下的小项：删 12 个没人用的旧别名变量、class 拼接统一成 cn、两处悬停操作补键盘显示」。

`c6`、`l3_c7`（长会话）在另一个 PR 里，另记一份。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 渲染端的样式和 14 个组件文件，`apps/web` 的样式和 18 个文件，`scripts/check-frontend-design-tokens.mjs`，前端规范、技术债、发布记录

**Key Actions:**

- **jsdom 31.3：试了，对不上，没有升**。在 Vitest 5.1.2、vm 池下桌面端测试交替各跑两遍：31.3 是 99.9、99.7 秒，27.4 是 127.6、127.9 秒，快约 22%。但 31.3 下有 3 条用例失败、2 个未处理的错误，最主要的一处不在我们的代码里：Vitest 给 `URL.createObjectURL` 垫的一层按两个旧路径找 jsdom 内部的 `implForWrapper`，jsdom 31 把那个文件改了名，Vitest 5.1.2 和 5.2.0-beta.3 都还没有跟上。依赖和锁文件没有动，结果和以后怎么升记在技术债「测试 / 渲染端耗时」一行。
- **旧别名变量**：桌面端 `styles/tokens.css` 别名层的 33 个变量里，删掉没有任何引用的 14 个，剩 19 个。审计时数的是 12 个，多出来的 `--color-sidebar-selected`、`--shadow-popover` 查了提交历史，从来没有被引用过。Web 端那份 `tokens.css` 的别名层（33 个）整层删掉，Web 端没有一处读它。
- **拼类名统一叫 `cn`**：桌面端别名 `cx` 的 23 处调用（10 个文件）改成 `cn`，`ui/Button.tsx` 里的 `export { cn as cx }` 删掉；`settings/SettingsPrimitives.tsx` 里还有一份自己照着写的 `cx`（实现一样，26 处调用），换成引入 `cn`。Web 端 `ui/cx.ts` 改名 `ui/cn.ts`，25 处调用（17 个文件）跟着改。用模板字符串拼的 `className`（桌面端 127 个文件 312 处，Web 端 1 处）没有改写，见下面「遗留」。
- **三处悬停显隐补上键盘聚焦**（审计写的是两处，搜了一遍是三处）：
  - 右侧面板标签上的关闭按钮（`RightPanelTabStrip.tsx`）：Tab 走到它上面时拿到了焦点，却还是透明的。
  - 侧栏工作区行的文件夹图标换成折叠箭头（`WorkspaceSection.tsx`）。
  - 交付文件卡片的说明文字换成「打开」（`TurnDeliverables.tsx`）；同目录的 `TurnChangesCard.tsx` 早就配了聚焦。
  - 三处都加 `group-has-[:focus-visible]…:`，只认键盘焦点，鼠标点过之后不会一直留着。
- **检查**：`check:frontend-tokens` 加一项 `hover-only-visibility`。`group-hover` 后面跟着管显隐的工具类（`opacity-100`、`opacity-0`、`hidden`、`inline`、`flex` 等）时，同一个类名字符串里要有带同一个工具类的聚焦变体。没有例外表，也没有基线；现在桌面端 18 个文件 25 处都配了，Web 端没有这种写法。
- **文档**：
  - `front-组件与交互模式规范.md` §8 加第 6 条（悬停显隐要配键盘聚焦，三种聚焦变体各自用在哪），§2 第 2 条原来只写悬停的例子补上聚焦。
  - `front-视觉token规范.md` §11 加一条拼类名用 `cn`，§13 的检查说明补一句。
  - `front-新功能开发清单.md` §2、§3 各加一行。
  - 学习沉淀 `tailwind-utility-conflict-order` 里的例子从 `cx(` 改成 `cn(`。
  - 技术债加三行（旧别名变量、拼类名的写法、检查脚本报的行号），改一行（jsdom 31）；发布记录加一条。

三处悬停显隐在真实浏览器里的结果（固定版本的无头 Chromium，mock 页面；键盘焦点用 Tab 键走到）：

| 位置 | 状态 | 改前 | 改后 |
|---|---|---|---|
| 右侧标签的关闭按钮（不透明度） | 键盘焦点在标签名上 | 0 | 1 |
| | 键盘焦点在关闭按钮上 | 0 | 1 |
| | 鼠标点标签后移开 | 0 | 0 |
| 工作区行的文件夹 / 箭头（不透明度） | 键盘焦点在名称或「新建会话」上 | 1 / 0 | 0 / 1 |
| | 鼠标点名称后移开 | 1 / 0 | 1 / 0 |
| 交付文件卡片显示的文字 | 键盘焦点在卡片上 | 说明文字 | 「打开」 |

平时和鼠标悬停时，三处改前改后都一样。

### 🧠 Design Intent (Why)

- **jsdom 31 为什么不先垫一层硬升**：要升得在测试 setup 里自己给 `URL.createObjectURL` 垫一个假实现，盖住 Vitest 的那一层，再改 3 处用例。用户定的是「对不上就放着」，所以只把量到的数字和原因记下来，留给用户决定要不要换这 22%。
- **别名为什么只删没人用的**：还有引用的 19 个共 114 处，几乎都在服务模型输出的内容样式里（Markdown、diff、工具结果），换成 `--act-*` 要逐个对照渲染结果，不是这一项的范围。删除前后把两端构建出来的 CSS 逐条声明比过：桌面端少 15 条（14 个别名，加上 Tailwind 主题层里只被别名 `--surface` 引用的 `--color-surface`），Web 端少 39 条（33 个别名，加上主题层里只被别名引用的 6 条），没有多出来的，也没有哪个变量变成读了却没有定义。
- **为什么不把 312 处模板字符串一起改成 `cn`**：那是 127 个文件的机械改动。仓库里同时开着一个碰十几个渲染端组件的大 PR，长会话那个 PR 也在改消息区，一起改只会制造冲突；其中还有把空格写在条件里面的写法，不能只靠查找替换。这次只把名字统一、约定写进规范，登记技术债。
- **为什么用 `group-has-[:focus-visible]` 而不是 `group-focus-within`**：`focus-within` 在鼠标点过之后也成立，点了工作区名称之后箭头会一直留着，直到焦点移走。`:focus-visible` 只在键盘操作时成立，鼠标用户看到的和原来完全一样。特异性上，`group-hover`、`group-has-[…]`、`focus-visible:` 这些变体都比单个 `opacity-0` 高一级，不靠样式表里的先后顺序。
- **为什么加检查而不是补组件测试**：jsdom 不算样式，组件测试只能断言类名字符串，和静态检查是一回事，而静态检查覆盖所有文件。规则是先写的：在修复之前的代码上它正好报出这三个文件的 5 处，修完后通过。真实效果用浏览器量。
- **没有单独落 execution plan**：四件互不相关的小事，每件都在一两个提交里做完。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 三处悬停显隐只在 Linux 的无头 Chromium 里对着 mock 页面量过，没有在 Electron 窗口里、也没有在 macOS、Windows 上看过；读屏软件没有试（这次没有改任何角色和名称）。建议在桌面端用 Tab 键走一遍侧栏的工作区行、右侧面板的标签和交付文件卡片。
  - jsdom 31 那条「自己垫 `URL.createObjectURL`」的路没有试，只是根据 Vitest 的代码推断可行。
- **遗留**（都已登记 `docs/exec-plans/tech-debt-tracker.md`）：
  - jsdom 31.3 没有升（「测试 / 渲染端耗时」）。
  - 旧别名变量还剩 19 个、114 处引用（「旧别名变量」）。
  - 模板字符串拼的 `className` 312 处没有改写，也没有检查拦新增（「拼类名的写法」）。
  - `check:frontend-tokens` 报的行号会比实际的小，原来就有，这次没有动（「检查脚本报的行号」）。
- **顺带看到、没有动的**：`RightPanelTabStrip.tsx` 关闭按钮在「确认关闭」状态下同时带 `opacity-0` 和 `opacity-100` 两个单类，现在生效的是后者，靠的是生成的样式表里的先后顺序。
- **提交历史**：Web 端 `ui/cx.ts` 的改名误进了本次的第一个提交，到「refactor(web): 拼类名的 cx 改名 cn」才补齐引用，中间三个提交上 Web 端过不了类型检查；二分查找经过这一段时跳过即可。
- **合并 main 之后**（推送前 main 合并了 #230 等六个 PR）：
  - #230 新加的 `composer/ComputerUseControls.tsx` 里有 1 处模板字符串拼的 `className`，现在是 128 个文件 313 处；规范和技术债表里的数已改，上面写的 312 处是合并之前数的。
  - 还有引用的别名（19 个、114 处）和配了聚焦的悬停显隐（18 个文件 25 处）合并前后一样。main 带进来的代码没有读被删掉的别名，也没有用 `cx`。
  - 两处冲突：发布记录 2026-12-22 一节的标题两边都改了，取 main 的标题再补上这次加的半句；技术债表相邻两行各被一边改了，两边的改动都保留。

### 📁 Files Modified

- `apps/desktop/src/renderer/styles/tokens.css`
- `apps/web/src/styles/tokens.css`
- `apps/desktop/src/renderer/components/ui/Button.tsx`、`ui/IconButton.tsx`
- `apps/desktop/src/renderer/components/settings/SettingsPrimitives.tsx`，`settings/models/` 下 6 个文件
- `apps/desktop/src/renderer/components/conversation/PinnedTurnPrompt.tsx`、`composer/MessageQueueTray.tsx`
- `apps/desktop/src/renderer/components/right-panel/RightPanelTabStrip.tsx`
- `apps/desktop/src/renderer/components/sidebar/WorkspaceSection.tsx`
- `apps/desktop/src/renderer/components/turn-tail/TurnDeliverables.tsx`
- `apps/web/src/ui/cn.ts`（原 `cx.ts`）和引用它的 17 个文件
- `scripts/check-frontend-design-tokens.mjs`、`scripts/test/frontend-design-tokens.test.mjs`
- `docs/design-docs/frontend/front-组件与交互模式规范.md`、`front-视觉token规范.md`、`front-新功能开发清单.md`
- `docs/learnings/2026-09/20260926-tailwind-utility-conflict-order.md`
- `docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`
