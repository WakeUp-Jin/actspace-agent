## [2026-12-17 09:16] | Task: 自进化页列表只留标题，详情改成整页

### Execution Context

- **Agent ID**: 主会话编排。A 页面由 Opus 子智能体执行；B 标题长度由 Codex 执行；模拟页面截图验收由 Sonnet 子智能体做；本篇 history 由 Sonnet 子智能体写。
- **Base Model**: A 为 Claude Opus，B 为 Codex，验收和 history 为 Claude Sonnet，主会话为 Claude
- **Runtime**: Claude Code CLI，macOS 本地工作区；`codex/optimize-harness-evolution` 分支原地做，接在第四版之后，只做本地提交，没有推送

### User Query

> 待审核列表每条只占两行（一行短标题、一行「改的是谁 · 种类」）。点标题整页切到这条修改的详情，顶栏左边是返回箭头。标题从源头写短。

### Changes Overview

**Scope:** `@actspace/shared`、`@actspace/plugin-manager`、`@actspace/harness-engineer`、`@actspace/harness-repo`、`@actspace/official-skills`、`apps/desktop`、设计文档

**用户能感知到的变化：**

- 待审核列表每条两行：第一行是标题，单行，超出截断；第二行是「改的是谁 · 种类」。原因不在列表上显示。「处理中」的行同样是标题加一行小字，状态在右边。
- 点标题整页切到详情，列表退场。详情是一列往下排，不用标签页：原因、依据、评估、回放（有才显示）、改了什么，每节左边一个小标签，内容宽度最多 760。
- 详情页顶栏左边是返回箭头加「Harness 自进化」，右边是「拒绝」「批准」，一直可见。按 Esc 也回列表。
- 拒绝理由和新 Agent 的名字都改成页内的一行输入，不再弹窗：点「拒绝」，顶栏下出现理由输入行（选填，Enter 提交）；会长出新 Agent 的修改点「批准并起名」，在同一位置出现名字输入行。原来的起名弹窗删除。
- 列表上的「批准」直接批准；列表上的「拒绝」和「批准并起名」进详情页，并带出对应的输入行。决定之后回到列表，那一行照旧显示结果，5 秒内可以撤销。
- 停在详情页时这条修改不再是待审核（在别处被决定、变成「需要更新」），自动回到列表。
- 二级页的返回统一用标题行左边的箭头：设置二级页和自进化历史页都是，历史页右上角的「返回」文字按钮去掉。
- `plugin_edit_submit` 的 `summary`（修改标题）最长 40 个字符，由工具自己检查，超出时返回的错误里写明实际长度（「summary 最长 40 个字符，现在写了 41 个。标题只写改了什么。」）。工程师提示词、插件仓库模板和 `actspace-docs` 技能说明里写明：标题只写改了什么，问题和原因写进 `reason`。对话里发起的修改走同一个工具，同样受限。已有的长标题不迁移，列表靠截断。

**Key Actions：**

- **页面（A）**：新增 `EvolutionDetailPage.tsx`（整页详情）和 `EvolutionDetailBack.tsx`（顶栏左边的返回）；`EvolutionPending.tsx` 改成两行列表；`EvolutionDetail.tsx` 由标签页改成五节；`ReasonBox`、`NameBox` 改成页内输入行；`EvolutionProcessing.tsx`、`EvolutionHistory.tsx` 标题单行截断；新增 `components/ui/BackIconButton.tsx`，设置页 `PageHeader` 和历史页共用；删除 `EvolutionNameDialog.tsx`。模拟数据加了一条长标题、会长出新 Agent 的待审核修改。
- **标题长度（B）**：`PLUGIN_EDIT_REVIEW_LIMITS` 加 `titleChars: 40`；`plugin-manager` 的 `tools.ts` 在执行器里检查长度；工程师提示词、仓库模板、`actspace-docs` 同步标题写法。
- **设计规范**：自进化页与接口（V2-03）第 3.3、3.6、3.8 节按整页详情和返回箭头改写，V3-03、V1-04、V4-03 里提到展开、标签页或标题的地方同步。

### Design Intent (Why)

读代码看不出来的决定：

- **回列表用箭头，不用面包屑。** 设置二级页已经用标题左边的箭头返回，自进化的历史页和详情页跟它统一，用户只需要认一种返回。窗口标题栏的后退、前进只记会话的访问顺序，而且只在对话视图可用，设置、扩展、名册也不接；要让它们认得详情页得先造一套覆盖所有页面的导航历史，这是单独的一件事，自进化页不自己造一套。
- **详情页的内容只用展开后已有的那些，不加新的数据和接口字段。** 这次只改版式和交互。
- **标题长度不写进参数格式的 `maxLength`。** 通用的参数校验先于工具执行器，遇到 `maxLength` 只会返回一句 `String is too long.`，模型看不到实际写了多少、该缩到多少。改成在执行器里自己检查，错误里写出上限、实际长度和「标题只写改了什么」，模型才知道怎么改。`reason` 原有的 `maxLength` 不动。
- **长度按 JavaScript 字符串的 `.length` 数，和 `reason` 一致。** 一个占两个码元的符号算两个字符。
- **已有的长标题不迁移。** 列表靠单行截断，完整标题放在 `title` 里。
- **Esc 先关最上层的东西。** 输入行出现时第一次 Esc 只收起输入行，没有输入行才回列表；回到列表后焦点回到刚才点的那一行的标题。

### 验证

主会话跑了全量检查：重新生成、构建、lint、类型检查、全部测试、契约矩阵、CI 脚本，全部通过。B 包的五个包测试通过，改前先写了会失败的测试（41 个字符被接受、提示词缺标题要求），改后通过。

模拟页面（`?mock=harness-evolution`）由 Sonnet 子智能体截图验收，对照 11 项，全部通过，浅色和深色各看了列表、详情、拒绝输入行、起名输入行、历史页：

- 6 条待审核每行两行，最长的标题被截断、仍是一行；「处理中」同样两行，「需要更新」的说明照旧显示，评估中的行没有原因，点标题不进详情。
- 详情页没有标签页，有回放的是五节，没有回放的是四节；内容宽度实测 760。
- 点返回箭头和按 Esc 都回列表，焦点回到那一行的标题；输入行出现时第一次 Esc 只收起输入行。
- 点列表上的「批准」不进详情；点「拒绝」「批准并起名」进详情并带出输入行；页面里没有 `role="dialog"` 的弹窗。
- 历史页标题左边是返回箭头，右上角没有「返回」文字按钮；把一条历史标题临时改成长文本，仍是单行截断。
- 760 宽下列表、详情、起名详情都没有横向滚动。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 开发版没有单独在真机上走一遍，页面只在模拟场景里验过。真实数据下的详情（回放、上下文改动、很长的真实标题）要在 Electron 里看一次。
  - 评估容器用的 Linux 命令行包要重打后才和源码一致：`plugin-manager` 改了 `plugin_edit_submit` 的检查。下次真跑评估前重打，已记在 `docs/todo.md`。这次没有跑评估。
- **遗留**：
  - 详情页里返回箭头悬停没有提示文字（历史页的有）；按钮本身带「Harness 自进化」文字和 `aria-label`。
  - 模拟验收里提到：运行卡片里「下次运行时，Harness 工程师会处理这些提醒。」是原有文案，不在这次范围内。

### Files Modified

- `apps/desktop/src/renderer/components/harness-evolution/{EvolutionDetailPage,EvolutionDetailBack,EvolutionPending,EvolutionDetail,EvolutionProcessing,EvolutionHistory,EvolutionTarget,evolution-ui,evolution-model,HarnessEvolutionPage}.tsx`（含 `.ts`），删除 `EvolutionNameDialog.tsx`
- `apps/desktop/src/renderer/components/ui/BackIconButton.tsx`、`settings/SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/mock/harness-evolution-fixture.ts`、`mock/scenarios/harness-evolution.ts`
- `apps/desktop/src/renderer/test/{harness-evolution-page,harness-evolution-agent-filter,harness-evolution-model}.test.*`
- `packages/util/shared/src/runtime-v2/permission.ts`
- `packages/harness-evolution/plugin-manager/src/{tools.ts,test/lifecycle.test.ts}`
- `packages/harness-evolution/harness-engineer/src/{engineer-prompt.ts,test/prompt.test.ts}`
- `packages/harness-evolution/harness-repo/src/templates/docs.ts`、`packages/skill/official-skills/skills/actspace-docs/SKILL.md`
- `docs/design-docs/自进化的方案设计/`（V1-04、V2-03、V3-03、V4-03）、`docs/FRONTEND_VERIFICATION.md`
