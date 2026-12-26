## [2026-12-26 20:45] | Task: 运行中的步骤全部平铺

### 🤖 Execution Context

- **Agent ID**: `主会话`
- **Base Model**: `claude-opus-5-6`
- **Runtime**: `Claude Code`

### 📥 User Query

> 「工作了 X」不喜欢，换一个称呼；按推荐的「过程 · 23 步 · 1 分 20 秒」来。
>
> 工具执行的链路只显示那么几行，其他的缩到里面去，不喜欢这个折叠。平铺步骤的只有正在跑的这一轮，最终回复出来之后它依旧会收起来。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer、`apps/web`、`packages/util/shared`、`scripts/perf-guards.json`、`docs`

**Key Actions:**

- **去掉「更早的 N 步」**：主会话、侧边对话、子 Agent 面板和 Space 成员标签，运行中的步骤全部按顺序平铺。结束后收成一行不变。
- **没变的行不重画**：`renderMessageList` 的每一行单独成组件，按内容比。没落盘的块每来一段输出都会重新生成一遍，`createdAt` 也跟着变，比引用没有用。比较函数 `sameShallow` 从 `space-timeline.ts` 挪到 `conversation/same-shallow.ts` 共用。
- **收起行改名**（用户选定）：「工作了 X」改为「过程 · N 步 · X」。步数只数工具调用，思考、文字、任务清单不算；只读到半截的一轮写不出完整步数，只显示「过程」。文案和数法在 `@actspace/shared` 的 `formatProcessLabel`、`countSteps`，桌面端、Space、手机端共用。
- **守卫替换（放宽，用户已同意）**：`running-process-rows-bounded` 换成 `running-process-rows-not-redrawn`。

### 🧠 Design Intent (Why)

折叠是 12-25 为性能加的。平铺只发生在正在跑的那一轮，历史轮次收起后里面的步骤不渲染，所以开销只跟这一轮的步数有关；主会话原来的问题是每段输出都把这一轮的每一行重画一遍，这个可以直接解决。

实测（Chrome 里的 mock 会话，Mac，开发构建，每档 3 次取中位数）：

| 步数 | 每段输出主线程，旧 → 新 | 每个新步骤，旧 → 新 | 切回会话，旧 → 新 |
| --- | --- | --- | --- |
| 50 | 15.1 → 11.9 ms | 11.9 → 13.1 ms | 34 → 38 ms |
| 100 | 15.4 → 12.4 ms | 12.4 → 15.0 ms | 37 → 40 ms |
| 200 | 14.7 → 11.8 ms | 13.2 → 14.0 ms | 36 → 56 ms |
| 400 | 12.6 → 12.8 ms | 13.9 → 16.7 ms | 39 → 68 ms |

各档最长帧间隔都是 17 毫秒。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在 Electron 里看真实的长任务，没有量 Space 成员标签，也没有量几个成员同时跑重命令、机器被占满时的切换耗时（12-25 加折叠主要为了这种情况）。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/conversation/{render-message,TurnView}.tsx`、`turns.ts`、`same-shallow.ts`
- `apps/desktop/src/renderer/components/messages/ToolActivityGroup.tsx`
- `apps/desktop/src/renderer/components/space/session/{SpaceStream.tsx,space-timeline.ts}`
- `apps/desktop/src/renderer/test/{process-row-render-count,tool-activity-group,space-session-flow}.test.tsx`、`space-session-timeline.test.ts`
- `scripts/perf-guards.json`

## 合并后补：截图基线

收起行改名后，`turn-deliverables` 浅色、深色两张截图基线没有一起更新，PR #285 合并时「桌面端截图比对」是红的。看过 CI 的差异图，变的只有「查看过程」→「过程 · 2 步」这一行，用 CI 画的图更新了这两张基线。
