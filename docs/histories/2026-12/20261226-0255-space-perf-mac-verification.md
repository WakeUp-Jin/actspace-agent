## [2026-12-26 02:55] | Task: 「后台命令很重时界面保持流畅」的 Mac 实机验收记录，更正「停成员」的入口说法

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核）`；验收由用户在 Mac 上另行完成

### 📥 User Query

> 我找 mac 验收了，这个是结果……发现 1 个明确问题：协调 Agent 无法整体停止成员。

### 🛠 Changes Overview

**Scope:** `docs`（没有改代码）

**Key Actions:**

- 把 Mac 验收的结果记在这里，技术债表「没有实机验证记录的功能」那一行删掉已经验过的项。
- 更正之前几处「协调 Agent 停成员」的说法（`20261225-2350-space-tab-tail-reread.md` 的实测一节、PR 描述、交给用户的验收清单、release notes）。实际情况见下面「停成员的入口」。

### Mac 实机验收

Apple M5（10 核、16 GB），macOS 26.3，Electron 开发构建，提交 `bd86b4c4f`。三个本机成员，各跑四次同一条 Space 测试命令，再各留一条后台 `sleep 600`。

| 项 | 结果 | 实测 |
|---|---|---|
| 跟手 | 通过（自动操作） | 三条测试重叠约 19 秒，输入、滚动、切标签都能完成；快照里慢交互 0 次，长任务 1 次 58 毫秒。真人连续打字和触控板手感没有判定 |
| 排队 | 通过 | 前两轮因为审批错开没有排队；第三、四轮出现 4 次排队，等 6、7、6、12 秒，结果末尾有 `Waited Ns before starting` |
| 优先级 | 通过 | 三个成员的命令和 Vitest 子进程 `NI` 都是 10 |
| 归档 | 通过 | 归档后三条后台命令在 7 毫秒内记为 stopped，1 秒后进程都不在了 |
| 停成员 | **没有入口** | 让协调 Agent 整体停一个成员，它回答没有这个工具，成员的后台命令还在 |
| 复制快照 | 通过 | 两次复制，末尾两段都有数 |
| 往上滚加载 | 通过（滚轮事件） | 往上滚 400 px 后历史自动接上，屏幕上的内容没有额外位移。没用物理触控板，惯性和顶部回弹没覆盖 |
| 步骤限量 | 通过 | 23 步时显示「更早的 13 步」加最近 10 步；同一轮里有还在跑的后台命令时，从它开始一直平铺（规范如此） |

验收期间还看到一条：成员标签的停止按钮中止了成员的运行，成员留在后台的命令还在。这是原有行为（和主会话的停止按钮一样），PR 描述的「已知的限制」里写着。

### 停成员的入口

服务里「停整个成员」这条路（`spaces.stopMember` 不带 `callId` → `stopSessionWork`）是对的，问题在它对本机成员没有入口：

| 入口 | 会不会连后台命令一起停 |
|---|---|
| 归档 Space | 会 |
| 移除成员（用户在 Space 设置里） | 会 |
| 远端成员标签的停止按钮（`spaces.stopMember`） | 会（在成员所在的那一端） |
| 本机成员标签的停止按钮 | 不会，只中止运行 |
| 协调 Agent | 没有停成员的工具（`packages/space/tool-space/src/manifest.ts` 里只有派活、发消息、加成员等） |

之前写「协调 Agent 停成员用的那条」是错的：在 Linux 上验的时候是直接调 `spaces.stopMember`，没有从协调 Agent 走。

### Unverified & Leftovers（未验证与遗留）

- **已定，不加**：问过用户要不要给协调 Agent 加停成员的工具、本机成员的停止按钮要不要连后台命令一起停。用户的决定是都不加：协调 Agent 要成员停下就发消息告诉它，成员自己停自己的后台命令，协调 Agent 不该管这个。这条写进了 `docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`。
- **未验证**：`bd86b4c4f` 之后的提交（按字数少挂、补一页不重建回复、不满一屏时自己往前补）没有在 Mac 上看过。
- **未验证**：物理触控板的惯性滚动和顶部回弹；生产构建。

### 📁 Files Modified

- `docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`、`docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`
