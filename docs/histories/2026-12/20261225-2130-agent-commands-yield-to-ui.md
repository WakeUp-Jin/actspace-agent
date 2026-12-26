## [2026-12-25 21:30] | Task: 成员命令给界面让路，侧栏列表不再跟着事件数重读

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> Space 里几个成员同时用 bash 跑很重的命令时，CPU 到 400%、内存净占用 5～6 GB，页面开始卡。成员频繁调工具这件事不改；要解决的是后台占用再大界面也得流畅，另外看看 bash 工具能不能稍微做点限制。

### 🛠 Changes Overview

**Scope:** `packages/util/shared`、`packages/sandbox/sandbox`、`packages/shell/tool-shell`、`packages/shell/tool-pwsh`、`packages/external-engine/engine-driver`、`apps/desktop` renderer、`scripts`、`docs`

**Key Actions:**

- **降优先级**：bash、PowerShell 的命令和外部引擎进程（Codex、Claude Code）启动后设为 nice 10（`AGENT_COMMAND_NICE`），在命令真正开始执行前设好，它再拉起的进程继承。
- **bash 引导**：`blockMs` 原来没有说明，现在写明「到时间没跑完就转后台，测试、构建、类型检查要给够时间」；转后台后的提示由「可以继续做别的」改成「再起重命令前先等它跑完」。
- **侧栏刷新**：会话列表的重读合并成每秒最多一轮（`createCoalescedRefresh`），原来是每条会话事件重读一次整表、读完接着读。登记性能守卫 `sidebar-refresh-coalesced`。
- **计划**：这次是「后台命令很重时界面保持流畅」四个包里的包 A。计划做完后已按约定删除，后三个包见同一天的另外三份 history。

### 🧠 Design Intent (Why)

Host 和界面跟成员拉起的命令原来是同一档优先级，命令的进程数超过核数时，Host 回一次读取、界面画一帧都要排队。Claude Code 这类终端工具不卡，是因为它们的界面不依赖另一个要抢时间片的服务进程。降一档之后机器空闲时命令照样全速，占满时界面和 Host 先拿到时间片。在 4 核 Linux 上开 8 个满载进程，前台一段固定计算从 59 毫秒变成 131 毫秒；后台进程降到 nice 10 后回到 59 毫秒。

用户实机的记录里，同一个成员 42 秒内起了 3 批测试，多数是把 `blockMs` 设得很小直接转后台。工具说明没讲 `blockMs` 是什么，转后台的提示又鼓励接着做别的，所以只改了这两句话，不拦命令。

降优先级用 `os.setPriority`，不用 macOS 的 `taskpolicy`：三个平台一套写法，子进程继承。在 4 核 Linux 上开 8 个满载进程，前台一段固定计算从 59 毫秒变成 131 毫秒，后台降到 nice 10 后回到 59 毫秒。只降一档，不用 macOS 的后台档（会被限到能效核、限磁盘）。

侧栏刷新只在渲染端合并。本机服务照旧每条事件发一次 `sessions-changed`：通知本身很小，贵的是整表重读；Web 端已经在自己那侧合并，服务端再合并会让两个客户端的延迟叠加。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：macOS 和 Windows 上降优先级的实际效果没有量过（开发机是 Linux）。建议在 macOS 上让几个成员同时跑测试，对比切成员标签、打字的手感，并在资源面板点「复制快照」。
- **未验证**：没有在 Electron 真实窗口里操作过，只跑了自动化测试。
- **遗留**：降优先级管不了内存挤满后换页引起的卡顿，由同一天的「重命令按负载排队」处理；Space 对话视图自身的开销见「运行中的过程行限量」那份 history。

### 📁 Files Modified

- `packages/util/shared/src/child-process-env.ts`
- `packages/sandbox/sandbox/src/{types.ts,node-ports.ts,execution.ts}`、`src/test/process-priority.test.ts`
- `packages/shell/tool-shell/src/{node-ports.ts,plugin.ts,texts.ts}` 及测试
- `packages/shell/tool-pwsh/src/plugin.ts`
- `packages/external-engine/engine-driver/src/process.ts` 及测试
- `apps/desktop/src/renderer/App.tsx`、`session/coalesced-refresh.ts` 及测试
- `scripts/perf-guards.json`
- `docs/design-docs/tool-system/agent-subprocess-runner-guidelines.md`、`docs/exec-plans/`
