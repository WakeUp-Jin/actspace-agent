## [2026-12-26 05:20] | Task: Space 指令改成主要由协调 Agent 写，新建 Space 时不再问

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> 我不建议在创建 Space 的时候就提供一个输入框让人去写，用户是不会去写的。使用方式应该是：聊天的时候系统摘取需要的全局指令自动写入；或者用户直接说「帮我把这个指令（或工作流程）写入到整个 Space 的全局指令里面去」。
>
> 不要再增加一个工具，没有意义。只要在协调 Agent 的系统提示里加一小块：有一个 Space 的全局记忆，它的路径在哪里，什么场景下要记录。它自己可以用 edit / write 工具去写。只有协调 Agent 能写。

### 🛠 Changes Overview

**Scope:** `packages/space/space`、`packages/space/tool-space`、`packages/core/runtime`、`packages/external-engine/engine-runner`、`packages/util/shared`、`apps/desktop`（renderer）、`apps/site`、`docs`

**Key Actions:**

- **文件成了唯一来源**（`storage.ts`、`service.ts`）：Space 服务新增 `syncInstructions(spaceId)`，有界读取 `AGENTS.md`（最多 64 KB），内容变了就换掉内存里那份并发 `space-changed`。调用点：本机会话每个 Turn 解析规则之前（`boot.ts`）、这个 Space 任何一条会话的 Turn 停下来时（`sessionChanged`）、`spaces.get`、给服务器成员发消息之前（`#send`）、给外部引擎拼提示之前（`engine-runner` 的 `prompt.ts`）。同一个 Space 的并发读取合成一次。
- **界面保存不盖掉别人刚写的**（`service.ts` 的 `update`）：改指令前先重读，文件已经不是调用方手上那份就抛 `CONFLICT`；读和保存并发时以保存为准（`instructionWrites` 计数）。
- **文件超过 64 KB**：只取前 64 KB 里完整的行（一行都放不下时退到完整字符），`SpaceRecord.instructionsOversize` 标记；这时 `update` 拒绝改指令。
- **协调 Agent 的系统提示多一段**（`texts.ts` 的 `coordinatorInstructions`，`context.ts`）：文件路径、什么时候写、什么不写、怎么写、写完告诉用户记了什么。合进 main 后 `report_to_user` 已经关掉（#284），这句跟着 `REPORT_TO_USER_ENABLED` 走：关着时写的是「在这一轮的最后一段回复里」。路径来自 `SpaceSessionContext.instructionsPath`（只有本机会话有，发给服务器成员前去掉）。成员没有这一段。
- **这一个文件对协调 Agent 免工作区范围审批**（`agent-factory-plugin.ts` 的 `coordinatorInstructionsPath`）：只放行读写，不放行删除；成员、子智能体、已归档的 Space 不放行；按真实路径比较。
- **新建 Space 弹窗去掉「指令」**（`NewSpaceDialog.tsx`）。
- **「指令」面板**（`InstructionsPanel.tsx`、`instruction-drafts.ts`）：草稿记下它照着改的那一份（`base`）。指令变了而没在改，跟着变；有草稿就出提示条「指令已被更新，你的改动还没保存。」，带「载入最新」「保留我的」。文件超限时只读并提示。空编辑器的占位改成「所有成员都要遵守的规矩。在对话里让协调 Agent 记下来，或直接在这里写」。
- **合进 main 后跟着改的**：main 把 Space 右栏改成了「面板可关可加、记在本机」（#281）。「指令」成了第六个 Space 面板：默认打开，能关，从「+」菜单或名字菜单的「指令」加回来（`view-store.ts` 的 `SPACE_PANELS`、`showInstructions`）。存面板列表的键升到 `actspace.space.panels.v2`：v1 那份存的时候还没有「指令」，读到时在末尾补上一次，原来关掉的面板照旧关着。六个标签在默认右栏宽度（390px）下放不下、第一个会被挤进溢出菜单，所以 Space 面板标签的左右内边距从 14/16px 收到 10/12px（`RightPanelTabStrip.tsx`）。
- **文档**：界面规范第 4 节、第 10.6 节；`agent-space-V1-03` 第 2.1 节；概念决策新增 B18；目录布局第 5 节；上下文引擎规范；权限模型的可写目录一节；官网 Space 文档；发布记录 12-26 那一条改写。

### 🧠 Design Intent (Why)

**为什么不加工具。** 协调 Agent 已经有 `read_file`、`edit_file`、`write_file`。再加一个「记指令」工具，要重新做一遍读、改、去重、冲突处理，模型还多一个要学的东西。它缺的只是两件事：知道文件在哪、什么时候该记；以及写这个工作区外的文件时不被审批拦住。这次只补这两件。

**为什么把文件改成唯一来源。** 上一版内容以内存为准，界面是唯一的写入方。现在协调 Agent 直接改文件，内存那份就会过期：成员读到旧的，界面保存时还会用旧的把新的盖掉。与其让文件工具写完后通知 Space 服务（又是一条专用通道），不如和别的规则文件一样每个 Turn 读一次。64 KB 的有界读取，工作量和会话长度无关。

**为什么只放行这一个文件，而且只放行读写。** 放行整个 Space 目录会让协调 Agent 不经审批就能改 `space.json`、看板和消息记录。删除不放行：文件不存在表示「还没从旧的 `space.json` 搬过来」，而且清空指令应该是用户的决定。

**为什么成员不能写是靠审批，不是硬拒绝。** 成员写这个文件和写工作区外任何文件走同一条路：默认要审批，完全访问权限下直接写。专门为这个文件加硬拒绝，要在文件工具里认识 Space，换来的只是挡住一个用户已经给了完全访问权限的成员。成员的提示里没有这个路径，也没有让它写的话。

**为什么有草稿时不自动合并。** 两边都是整份 Markdown，自动合并会悄悄改掉其中一边的句子。所以只提示，让用户选一份。「保留我的」之后保存会替换协调 Agent 刚写的内容，这是用户点过的选择。

**为什么提示词里写「下一轮起生效」。** 规则在每个 Turn 开始时解析一次，协调 Agent 自己写的那一轮系统提示不变。提示里说明这一点，免得它写完又去逐个通知成员。

### Unverified & Leftovers（未验证与遗留）

- **已在真实 Electron 窗口里验过**（合进 main 之后重跑的一遍；macOS VM，`pnpm dev:log`，单独的 `ACTSPACE_HOME`，界面经 Chrome 调试端口操作）：新建弹窗只有名字、工作目录、成员；空的「指令」面板显示新占位；协调 Agent 用 `write_file` 新建、之后用 `read_file` + `edit_file` 追加，都没有审批卡，消息流里是普通的文件修改记录；那一轮停下后右栏自动出现新内容；直接问成员，它的系统提示词里有刚记的两条；面板里留着草稿时协调 Agent 再写一条，出提示条，点「载入最新」后是三条；对照步骤里让协调 Agent 写同一个 Space 目录下的 `notes.md`，照旧出审批卡；关掉「指令」标签后从名字菜单的「指令」加回来；390px 宽的右栏里六个标签都在，没有溢出菜单。
- **未验证：真实模型会不会在合适的时候记。** 验收用的是本机假模型：只有用户消息里出现「写进 Space 指令：……」时才按固定脚本调工具。「用户没明说、但定下了长期规矩时主动记」「不把一次性的要求记进去」「去重、不整份重写」这些全靠提示词，没有用真实模型试过，也没有评测。
- **未验证**：「保留我的」之后保存、文件超过 64 KB 的只读提示、带着草稿切走再回来的提示，只有 renderer 单测，没有在窗口里走。服务器成员和外部引擎成员拿到新内容只有单测。
- **未验证**：深色主题下的提示条。用的是已有的 `bg-warning-soft` / `text-on-warning`，`check:frontend-theme` 通过，没有截图看。
- **需要维护者看一眼**：Space 面板标签的内边距是 #281 刚调过的，这次为了放下第六个又收了 4px。悬停时的关闭按钮离文字更近了（没有压住字）。
- **遗留**：直接改文件（不经协调 Agent、不经界面）后，右栏要等下一次有成员干活或重新打开这个 Space 才会变，没有文件监听。
- **遗留**：成员在完全访问权限下仍然能改这个文件（见上面的设计取舍）。
- **遗留**：官网截图 `home/space-team.png` 还是上一篇 history 里记的旧图。

### 📁 Files Modified

- `packages/space/space/src/storage.ts`
- `packages/space/space/src/service.ts`
- `packages/space/space/src/test/instructions.test.ts`
- `packages/util/shared/src/space/space.ts`
- `packages/core/runtime/src/startup/boot.ts`
- `packages/core/runtime/src/harness/agent-factory-plugin.ts`
- `packages/core/runtime/src/harness/agent-factory-plugin.test.ts`
- `packages/core/runtime/src/space-e2e.test.ts`
- `packages/external-engine/engine-runner/src/prompt.ts`
- `packages/external-engine/engine-runner/src/test/prompt.test.ts`
- `packages/space/tool-space/src/context.ts`
- `packages/space/tool-space/src/texts.ts`
- `packages/space/tool-space/src/service-keys.ts`
- `packages/space/tool-space/src/test/helpers.ts`
- `packages/space/tool-space/src/test/lifecycle.test.ts`
- `apps/desktop/src/renderer/components/space/dialogs/NewSpaceDialog.tsx`
- `apps/desktop/src/renderer/components/space/panel/InstructionsPanel.tsx`
- `apps/desktop/src/renderer/components/space/model/instruction-drafts.ts`
- `apps/desktop/src/renderer/test/space-instructions-panel.test.tsx`
- `apps/desktop/src/renderer/test/space-dialogs.test.tsx`
- `apps/desktop/src/renderer/components/space/model/view-store.ts`
- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
- `apps/desktop/src/renderer/components/space/panel/panel-meta.ts`、`panel-kind-icons.tsx`、`SpaceObjectMenu.tsx`
- `apps/desktop/src/renderer/components/right-panel/RightPanelTabStrip.tsx`
- `apps/desktop/src/renderer/test/space-model-view-store.test.ts`、`space-right-panel.test.tsx`、`composer-engine.test.tsx`
- `docs/design-docs/frontend/front-右侧面板与文件渲染规范.md`、`front-工作台布局与面板交互规范.md`
- `docs/design-docs/多智能体协作/front-space-统计.md`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`
- `docs/design-docs/多智能体协作/agent-space-概念决策.md`
- `docs/design-docs/core-directory-layout.md`
- `docs/design-docs/上下文管理引擎设计/agent-context-engine.md`
- `docs/design-docs/execution-safety/agent-tool-permission-model.md`
- `docs/releases/feature-release-notes.md`
- `apps/site/src/content/docs/space.md`
