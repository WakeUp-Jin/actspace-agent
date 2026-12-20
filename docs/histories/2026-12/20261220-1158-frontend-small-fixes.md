## [2026-12-20 11:58] | Task: 前端三个小修：输入框关拼写检查、20 处弱化文字换色、等宽字体回退

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 三个小项放进一个 PR：Composer 关拼写检查、约 20 处 text-subtle 换色、等宽字体回退

这三项来自前端审计，是用户选中的后续之一。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（输入框、13 个组件文件、`appearance/fonts.ts`、`styles/tokens.css`、测试）、`apps/web/src`（`styles/tokens.css`、测试）、文档。

**Key Actions:**

- **输入框关拼写检查**（`composer/ComposerInput.tsx`）：`<textarea>` 加 `spellCheck={false}`。新建页和对话中用的是同一个输入框，两处都生效。
- **20 处承载信息的文字不再用 `text-text-subtle`**：视觉 token 规范 §1 第 5 条写的是 `text-subtle` 只用于箭头、占位符这类装饰，不承载信息。这 20 处是要读的字，却用了它，浅色主题下对比度只有 3.3 到 3.7。
  - 普通小字换成 `text-text-faint`（13 处）：Harness 统计「值得关注」里的类别和排名序号、下划线标签上的计数、模型字段输入框里的单位、使用统计明细表里的「未知」和「—」、资源占用小图的时间轴、Skills 的「来源路径」、不可用工具的名字、本地更新的「当前进程」「Electron packaged」「日志」（含进度对话框里的一处）。
  - 带底色的小标签换成 `text-text-muted`（6 处）：「和内置的比较」、「不可用」、插件目录、插件包的工具名、插件包的生效结果、上下文改动方式（追加 / 覆盖 / 新增）。标签的底是 `surface-subtle`，`faint` 在它上面浅色只有 4.28。
  - 模型字段标题后面的「· 已 ×0.6」去掉了颜色类，继承标题的 `faint`（1 处）。
  - 改完后渲染端还有 16 处 `text-text-subtle`：图标、`·` 和 `+` 分隔符、下拉框没选时的占位文字、小图的线条。
- **等宽字体栈补上系统自带的字体**：
  - 两份 `tokens.css` 的 `--act-font-mono`：`"SFMono-Regular", "Cascadia Code", "JetBrains Mono", monospace` 后面三个点名的字体和 `monospace` 之间加了 `ui-monospace, Menlo, Consolas`。
  - `appearance/fonts.ts` 的四个代码字体预设：`system-mono` 加了 `ui-monospace, Menlo`；`jetbrains`、`fira`、`source` 加了 `Menlo`。桌面端启动后用的是这里的栈（`apply.ts` 会覆写 `--act-font-mono`），`tokens.css` 的默认值只在外观设置生效之前和 Web 端起作用，所以两处都要改。
- **测试**：`composer.test.tsx` 加 1 条（两种布局下输入框都关了拼写检查）；`appearance.test.ts` 加 5 条（四个预设和 `tokens.css` 默认值：最后一项是 `monospace`，前面有 `ui-monospace`、`Menlo`、`Consolas`）；Web 新文件 `code-font-stack.test.ts` 1 条（同样的断言）。
- **文档**：视觉 token 规范 §5.2 加一条等宽字体回退的规则；聊天输入框规范加一句拼写检查；技术债登记 `faint` 在几种底色上对比度不够。

### 🧠 Design Intent (Why)

- **拼写检查**：提示词里多是路径、命令、标识符和中英混排，拼写检查只会给它们画红线。设置页里写 Agent 指令的输入框、Markdown 编辑器早就关了，输入框是漏掉的一处。
- **换成哪一档按底色定**：`faint` 在 `surface`、`app-bg` 上是 4.84、4.52，够用；在 `surface-subtle` 上只有 4.28，所以带底色的标签用 `muted`（5.03）。没有给这 20 处新造颜色。
- **等宽字体为什么要点名系统字体**：等宽字体不打包。Electron 里通用的 `monospace` 是 Courier New，点名的字体一个都没装时，代码、命令、diff 会用它显示。macOS 自带 Menlo，Windows 自带 Consolas，写在 `monospace` 前面就不会落到 Courier New。`ui-monospace` 在 macOS 上是 SF Mono，浏览器不认识它时会跳过，用后面的 Menlo。
- **没动 Web 端的输入框**：Web 端主要在手机上用，手机上的拼写检查和输入法的自动纠正是一回事，关掉的取舍和桌面不一样，任务里也只点了桌面的 Composer。

### 验证

- **单测**：桌面 `appearance.test.ts` 加 `composer.test.tsx` 133 条通过，Web `code-font-stack.test.ts` 1 条通过。两端 `typecheck`、`pnpm lint`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme` 通过。
- **变异**（都已还原）：去掉 `spellCheck={false}`、把 `system-mono` 的栈改回去、去掉 `jetbrains` 预设里的 `Menlo`、把桌面和 Web 两份 `tokens.css` 的栈各自改回去，五次都是正好对应的那一条失败。
- **没有给 20 处换色加自动检查**：一处文字是装饰还是要读的信息，脚本判断不了。留下的 16 处 `text-text-subtle` 是逐个看过的。
- **Chrome（桌面端 renderer 加 mock 数据，浅色、深色各一遍）**：20 处逐处走到跟前，读元素算出来的文字色和它下面第一层不透明的底色，算对比度：

| 位置 | 底色 | 改之前（浅 / 深） | 改之后（浅 / 深） |
| --- | --- | --- | --- |
| 「值得关注」类别、排名序号、模型字段的单位和价格倍率、使用统计的空值、资源占用时间轴、Skills 来源路径、本地更新三行 | `surface` | 3.71 / 3.46 | 4.84 / 5.18 |
| 下划线标签上的计数 | `app-bg` | 3.46 / 3.97 | 4.52 / 5.93 |
| 六种带底色的小标签 | `surface-subtle` | 3.28 / 3.25 | 5.03 / 7.01 |
| 不可用工具的名字、本地更新进度对话框里的日志路径 | `surface-subtle` | 3.28 / 3.25 | 4.28 / 4.85 |

  - mock 里没有的数据是在页面里临时换掉桥接返回值补的（两条 Skill；一份 macOS 的本地更新状态，并把 `navigator.platform` 改成 `MacIntel`），没有改仓库文件。
  - 输入框的 `spellcheck` 属性在新建页和对话中都是 `false`。
  - 页面上还带 `text-text-subtle` 的可见元素只有图标、分隔符和占位符。
- **等宽字体（这台 Linux，Chrome，CDP 读实际用到的字体）**：
  - 机器上装了 Cascadia Code，改前改后实际用的都是它。
  - 把点名的字体换成不存在的名字来模拟「一个都没装」：`ui-monospace` 和 `Consolas` 夹在栈中间时被跳过（后面跟 `monospace` 时，用的字体和只写 `monospace` 一样），不会落到别的字体上。
  - 这台虚拟机的 `/etc/fonts/local.conf` 把 `Menlo` 映射成了 JetBrains Mono，所以模拟时新的栈落到 JetBrains Mono，旧的栈落到 Liberation Mono。这是这台机器自己的配置，一般的 Linux 桌面没有这条映射，`Menlo` 会被跳过，结果和改之前一样。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - macOS 和 Windows 上等宽字体实际落到哪个字体没有实测，这台机器是 Linux。预期：
    - macOS 桌面端：没装 SF Mono 的用户，原来落到 Consolas（装了 Office 时）或 Courier New，现在是 SF Mono 或 Menlo。这是这次改动里看得见的变化。
    - Windows 桌面端：默认预设不变，原来就写了 Consolas。
    - Web 端：iPhone 的 Safari 里原来是 Courier，现在是 SF Mono。
    - 建议在 macOS 和 iPhone 上各打开一条带代码块的回复看一眼。
  - 本地更新的三行和进度对话框只在 macOS 上显示，这里是改了 `navigator.platform` 在 Chrome 里看的，没有在 macOS 的 Electron 里看。
  - 拼写检查的红线没有在 Electron 里实际对比，只确认了属性。
- **遗留**：
  - 不可用工具的名字、本地更新进度对话框里的日志路径在浅色 `surface-subtle` 上是 4.28，仍不到 4.5。没有把这两处提到 `muted`：可用的工具名是 `muted`，不可用的要比它淡一档才分得开（旁边另有「不可用」三个字，颜色不是唯一的区分）；日志路径和它上面的「更新时间」是同一档。`faint` 在 `sidebar`、`surface-subtle`、悬停、选中底色上不够的问题要靠调整 `faint` 的色值解决，几档文字色怎么分是设计取舍，要先出方案。已登记到技术债「前端设计 token 遗留」。
  - 发布记录没有在这个 PR 里写：同一批还有几个并行的 PR，都往 `feature-release-notes.md` 顶部加条目会互相冲突，合并后统一补。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/composer/ComposerInput.tsx`
- `apps/desktop/src/renderer/components/UsageStatisticsPage.tsx`
- `apps/desktop/src/renderer/components/context-changes/ContextChangeEntries.tsx`
- `apps/desktop/src/renderer/components/extensions/PluginBundlesGroup.tsx`
- `apps/desktop/src/renderer/components/extensions/PluginsSection.tsx`
- `apps/desktop/src/renderer/components/extensions/SkillsSection.tsx`
- `apps/desktop/src/renderer/components/harness-stats/HarnessStatsCards.tsx`
- `apps/desktop/src/renderer/components/messages/PluginEditApproval.tsx`
- `apps/desktop/src/renderer/components/settings/dialogs/LocalUpdateProgressDialog.tsx`
- `apps/desktop/src/renderer/components/settings/hosts/HostServerRow.tsx`
- `apps/desktop/src/renderer/components/settings/models/model-fields.tsx`
- `apps/desktop/src/renderer/components/settings/resources/ResourceUsageSection.tsx`
- `apps/desktop/src/renderer/components/settings/sections/LocalUpdateSection.tsx`
- `apps/desktop/src/renderer/components/ui/UnderlineTabs.tsx`
- `apps/desktop/src/renderer/appearance/fonts.ts`
- `apps/desktop/src/renderer/styles/tokens.css`
- `apps/desktop/src/renderer/test/appearance.test.ts`
- `apps/desktop/src/renderer/test/composer.test.tsx`
- `apps/web/src/styles/tokens.css`
- `apps/web/src/test/code-font-stack.test.ts`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/design-docs/frontend/front-聊天输入框规范.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261220-1158-frontend-small-fixes.md`
