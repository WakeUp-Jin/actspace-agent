## [2026-12-26 02:45] | Task: 给 Space 加「Space 指令」：一份所有成员都要遵守的 AGENTS.md

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> Space 应该有一份所有 Agent 都要遵守的指令。不能写到项目的 AGENTS.md 里：一个 Space 会打开很多项目，一个项目也会被多个 Space 打开，指令会混在一起。简单一点，它不是记忆模块。
>
> 1. 后端：用上下文管理引擎的方式加进去，增加一种上下文，在轨迹和上下文面板里都能看到，类似 Agent 的规则。
> 2. 存储：它本身就是一个 AGENTS.md 文件，不另外新建别的文件形式。
> 3. 前端：在右栏的标签（成员、看板、库、动态、统计）里加一个入口查看，Markdown 格式，可以修改。

### 🛠 Changes Overview

**Scope:** `packages/context/prompt`、`packages/space/space`、`packages/space/tool-space`、`packages/core/runtime`、`packages/util/shared`、`packages/external-engine/engine-runner`（测试）、`apps/desktop`（renderer）、`docs`

**Key Actions:**

- **规则来源多一条 `host/space-instructions`**（`host-context.ts`）：`withSpaceInstructions` 把 Space 指令插在全局链之后、项目链之前，带这个文件的路径和内容摘要；空内容或和别的规则重复时不加。Chat 模式保留它（`isChatInstructionId`）。
- **prompt port 带上会话 id**（`plugin.ts`）：`resolveSource(workspaceRoot, sessionId)`、`resolveUserSource(sessionId)`。`core/runtime` 的 `boot.ts` 在一处包装这个 port：按会话 id 向 Space 服务要内存里的指令，CLI 和桌面两个 Host 的接线都不用动。
- **指令存成 `<Space 目录>/AGENTS.md`**（`storage.ts`、`service.ts`）：`space.json` 里的 `instructions` 固定写空字符串；启动时读文件，旧版本留在 `space.json` 里的正文搬进文件一次；`create` / `update` 改了才写，原子写入；上限 64 KB。
- **Space 补充不再重复指令**（`tool-space` 的 `context.ts`、`texts.ts`）：本机会话的 `space-info` 补充去掉指令；新登记一段文本 `message/space/instructions`，只在有指令时写进给服务器成员和外部引擎的 Space 信息里。
- **右栏第六个固定标签「指令」**（`InstructionsPanel.tsx`、`instruction-drafts.ts`）：复用「文件」面板的 Markdown 编辑器，预览和源码都能改；「保存」、⌘S、「还原」、未保存圆点；草稿按 Space 记在这次打开里；已归档只读。编辑器核心加了一个可选的 `placeholder`。
- **成员的系统段**（`texts.ts` 的 `worker`）：「Space 的名字、说明和成员名单在对话里」去掉「说明」，指令现在在规则里。
- **合并旧的「说明」**：删掉名字菜单的说明弹窗（`SpaceInstructionsDialog.tsx`）和设置页「基本」里的说明文本框；名字菜单的「指令」改成展开右栏并切到这个标签；新建弹窗的字段改名「指令」。
- **前缀进程测试改了一处预期**（`scripts/test/host-prompt-cache-prefix-process.test.mjs`，登记在 `perf-guards.json`）：原来断言「改 Space 说明后协调 Agent 的系统提示词不变、新内容在用户消息里」。现在改 Space 指令等于改一份规则文件，断言变成：协调 Agent 的系统提示词在下一个 Turn 的第一个请求变一次、之后稳定，新内容只在系统提示词里出现一次、不在用户消息里；另外两条不属于这个 Space 的会话前缀不变。其余步骤（归档、取回、重启）照旧要求逐字节一致。
- **发布记录**：`feature-release-notes.md` 12-26 加「新功能」一条。
- **上下文面板的规则行**（`ContextEntryList.tsx`，在真实窗口里看到问题后改的）：Space 右栏宽度下，规则行原来显示成「actspace.context-rules AGENT…」，看不出是哪一份。现在 Space 指令行首写「Space 指令」，路径用浅色跟在后面；规则行不再显示来源 chip（所有规则都是同一个来源）。别的分类不变。
- **轨迹**（`context-sections.ts`）：给 `host/space-instructions` 补了没有路径时的标题。有路径时和别的规则一样显示路径。

### 🧠 Design Intent (Why)

**为什么不新加一个概念，而是把「说明」改成「指令」。** Space 原本就有 `instructions`（界面上叫「说明」），设计决策 B4、B10 写的是「用户写给成员的规则就是这里的说明」，而且已经发给所有成员。再加一份「全局指令」会有两个地方写同一类东西。所以只留一个：存储换成 `AGENTS.md`，进上下文的方式换成规则，入口搬到右栏。决策记为 B17。

**为什么本机成员走规则、不走原来的补充。** 补充是对话里的一段文字，只在变化时追加，上下文压缩之后可能被概括掉；规则在系统提示词里，每个请求都在，轨迹和上下文面板也已经会按「规则」展示它。规则文件变化本来就是允许改系统提示词的六种情况之一，所以不破坏前缀缓存的约定。服务器成员和外部引擎没有本机的规则来源，继续走文字。

**代价：改一次指令，这个 Space 的本机会话各丢一次系统提示词缓存。** 这和改项目的 `AGENTS.md` 是同一种代价，属于「六种允许改写系统提示词的变化」的第 1 种（已写进上下文引擎规范）。指令不改就没有影响。这是把指令做成规则的直接后果，需要维护者在 PR 上确认。

**为什么内容以内存为准、不每个 Turn 读盘。** 三条路（本机规则、服务器成员、外部引擎）要拿到同一份；服务器成员的调用上下文和外部引擎的提示本来就从 Space 服务的内存里取。每个 Turn 读盘只会让本机成员先看到手改的文件，别的成员看不到。代价是服务运行期间手改文件要重启才生效，写进了设计文档。

**为什么 `space.json` 还留着空的 `instructions`。** 更早的版本加载时要求这个字段是字符串，缺了会拒绝整条记录。留着它，降级后 Space 还能打开（只是看不到指令）。

**为什么清空写空文件、不删文件。** 文件不存在表示「还没从旧的 `space.json` 搬过来」。清空时删文件的话，遇到还带着旧正文的 `space.json`，下次启动会把旧正文又搬回来。

### Unverified & Leftovers（未验证与遗留）

- **已在真实 Electron 窗口里验过**（macOS VM，`pnpm dev:log`，单独的 `ACTSPACE_HOME`，界面经 Chrome 调试端口操作，截屏是系统截屏）：新建 Space 时写指令、右栏「指令」的预览和源码、未保存圆点、「还原」、⌘S 和「保存」、提示「指令已保存」、名字菜单「指令」、深色、空指令的占位文字、已归档只读；协调 Agent 和本机成员的出站请求里系统提示词带着指令，改后下一轮是新内容，没有指令的 Space 和普通会话不带；上下文面板「规则」里有这一项，展开是正文；退出重启后内容还在，手改的 `AGENTS.md` 重启后生效，把正文放回 `space.json` 并删掉文件后启动会重新生成文件；Journal 里改过一次指令的会话有两条 `request/system-prompt`。
- **未验证**：模型是本机的假模型服务（OpenAI 兼容接口，只回报系统提示词里有没有 Space 指令），所以「真实模型会不会照着做」没有验。协调 Agent 用 `message_agents` 派活的路径没有在窗口里走（直接在成员标签里对成员说话验的）。服务器成员和外部引擎成员拿到的文字只有单测。
- **未验证**：轨迹视图。Space 里现在没有打开轨迹的入口（上下文面板的「在轨迹中打开」在 Space 里点了没有反应，这次没有动），这一行的显示只有 `trajectory-context-sections.test.ts`。
- **未验证**：本机（macOS VM）跑 `pnpm test:changed` 时有两条和这次改动无关的失败：`@actspace/context-background-tasks` 的 `source.test.ts` 断言里写死了 UTC 日期，VM 时区是 -07:00（`TZ=UTC` 下通过）；`@actspace/sandbox` 的 `process-priority.test.ts` 在并行负载下偶发一次，单跑通过。都没有改。
- **未验证**：右栏多了一个标签，`test:visual` 的截图基线只认 Linux x64，本机（macOS）跑不了，由 CI 比对；目前的截图场景都不开 Space 右栏，预计不受影响。
- **遗留**：官网截图 `home/space-team.png`（首页和文档 Space 在用）里右栏还是五个标签。这张图要在 Linux 上按固定字体别名拍，这次没有重拍，已记进 `apps/site/SCREENSHOTS.md` 的建议重拍列表。
- **遗留**：成员开的子智能体不带 Space 指令（和原来的「说明」一样）。需要时再定。
- **遗留**：轨迹和上下文面板里这条规则的标题是文件的绝对路径，和别的规则一致；路径里是 Space 的 id，不是名字。

### 📁 Files Modified

- `packages/context/prompt/src/host-context.ts`
- `packages/context/prompt/src/plugin.ts`
- `packages/context/prompt/src/core-contributors.ts`
- `packages/context/prompt/src/test/host-context.test.ts`
- `packages/context/prompt/src/test/turn-cache.test.ts`
- `packages/space/space/src/storage.ts`
- `packages/space/space/src/service.ts`
- `packages/space/space/src/index.ts`
- `packages/space/space/src/test/instructions.test.ts`
- `packages/util/shared/src/space/space.ts`
- `packages/core/runtime/src/startup/boot.ts`
- `packages/core/runtime/src/space-e2e.test.ts`
- `packages/space/tool-space/src/context.ts`
- `packages/space/tool-space/src/texts.ts`
- `packages/space/tool-space/src/test/lifecycle.test.ts`
- `packages/external-engine/engine-runner/src/test/prompt.test.ts`
- `scripts/test/host-prompt-cache-prefix-process.test.mjs`
- `docs/releases/feature-release-notes.md`
- `apps/site/src/content/docs/space.md`、`apps/site/CONTENT_SOURCES.md`、`apps/site/SCREENSHOTS.md`
- `docs/design-docs/多智能体协作/agent-space-服务器Agent.md`、`agent-space-外部引擎Agent.md`、`docs/design-docs/架构优化/服务边界-V2-04-Space成员和审批.md`
- `packages/server-agent/tool-space-remote/README.md`
- `apps/desktop/src/renderer/components/space/panel/InstructionsPanel.tsx`
- `apps/desktop/src/renderer/components/space/model/instruction-drafts.ts`
- `apps/desktop/src/renderer/components/space/model/view-store.ts`
- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
- `apps/desktop/src/renderer/components/space/panel/panel-meta.ts`
- `apps/desktop/src/renderer/components/space/panel/panel-kind-icons.tsx`
- `apps/desktop/src/renderer/components/space/tabs/SpaceNameMenu.tsx`
- `apps/desktop/src/renderer/components/space/dialogs/SpaceInstructionsDialog.tsx`（删除）
- `apps/desktop/src/renderer/components/space/dialogs/NewSpaceDialog.tsx`
- `apps/desktop/src/renderer/components/space/settings/BasicSection.tsx`
- `apps/desktop/src/renderer/components/space/settings/use-blur-save.ts`
- `apps/desktop/src/renderer/components/markdown-editor/MarkdownEditor.tsx`
- `apps/desktop/src/renderer/components/markdown-editor/core/config.ts`
- `apps/desktop/src/renderer/components/markdown-editor/core/layer-bridge.ts`
- `apps/desktop/src/renderer/styles/markdown-editor.css`
- `apps/desktop/src/renderer/trajectory/context-sections.ts`
- `apps/desktop/src/renderer/components/right-panel/context/ContextEntryList.tsx`
- `apps/desktop/src/renderer/test/context-entry-list-rules.test.tsx`
- `apps/desktop/src/renderer/mock/space-handlers.ts`
- `apps/desktop/src/renderer/mock/space-fixture.ts`
- `apps/desktop/src/renderer/test/space-instructions-panel.test.tsx`
- `apps/desktop/src/renderer/test/space-right-panel.test.tsx`
- `apps/desktop/src/renderer/test/space-settings.test.tsx`
- `apps/desktop/src/renderer/test/trajectory-context-sections.test.ts`
- `docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`
- `docs/design-docs/多智能体协作/agent-space-概念决策.md`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/上下文管理引擎设计/agent-context-engine.md`
- `docs/design-docs/core-directory-layout.md`
- `docs/design-docs/frontend/front-Context面板规范.md`
- `packages/context/README.md`、`packages/context/prompt/README.md`
- `packages/space/README.md`、`packages/space/space/README.md`、`packages/space/tool-space/README.md`
