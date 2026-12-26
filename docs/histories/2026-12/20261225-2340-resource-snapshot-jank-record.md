## [2026-12-25 23:40] | Task: 资源快照带上界面卡顿和服务请求耗时，计划收尾

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> Space 里几个成员同时跑很重的命令时页面卡。后台占用再大，界面也要流畅。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（main、renderer）、`scripts`、`docs`

**Key Actions:**

- **服务请求耗时**（`main/resource-monitor/call-latency.ts`）：主进程发给本机服务的每次请求记下方法名和耗时，写进 512 格的环。「复制快照」里加一段：最近 2 分钟的请求数、超过 200 ms 的次数、最慢的 5 条。
- **界面卡顿**（`renderer/jank-record.ts`）：用浏览器的 `longtask` 和 `event` 记录，记下长任务和慢交互，写进 256 格的环。一次点击浏览器会报好几条事件，按交互编号并成一条。复制快照时接在主进程给的文本后面。
- **守卫**：登记 `jank-and-call-records-bounded`。
- **计划收尾**：「后台命令很重时界面保持流畅」四个包做完，计划按约定删除。没做的和没验的分别登记到性能任务表（L5）、技术债表和「没有实机验证记录的功能」；决定的理由补进对应的 history。

### 🧠 Design Intent (Why)

前三个包在 Linux 上都没法确认 macOS 真机上的效果。原来的资源面板只有 Electron 主进程的事件循环延迟，界面线程卡、本机服务慢都看不出来。下次再卡，复制一份快照就能分清是机器太忙界面没轮到时间片（慢交互的「等待」长）、界面自己的脚本慢（长任务多），还是本机服务忙不过来（服务请求慢）。

两段都只进快照，不进界面：平时没人看，卡的时候才要。

没有给本机服务加事件循环延迟的接口。请求耗时已经把「服务回得慢」量到了，而且是界面实际感受到的那个数。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：在 Chrome 里打开开发版界面，用一个 400 ms 的点击处理函数占住界面线程，快照里出现 1 次慢交互（408 ms）和对应的长任务。
- **未验证**：没有在 Electron 里点过「复制快照」，服务请求那一段只有单元测试。
- **未验证**：整个计划在 macOS 真机上的效果，要验的项列在技术债表「没有实机验证记录的功能」里。

### 📁 Files Modified

- `apps/desktop/src/main/resource-monitor/{call-latency.ts,snapshot-text.ts,monitor-controller.ts}`、`src/main/{service.ts,index.ts}`
- `apps/desktop/src/renderer/{jank-record.ts,main.tsx}`、`components/settings/resources/ResourceUsageSection.tsx`
- `apps/desktop/src/main/test/resource-call-latency.test.ts`、`src/renderer/test/{jank-record,resource-usage-section}.test.ts(x)`
- `scripts/perf-guards.json`
- `docs/design-docs/frontend/front-资源监控规范.md`、`docs/exec-plans/`（删除计划，登记遗留）、`docs/histories/2026-12/`（补决定的理由）、`docs/releases/feature-release-notes.md`
