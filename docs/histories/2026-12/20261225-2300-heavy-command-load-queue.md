## [2026-12-25 23:00] | Task: 重命令按负载排队，停成员和归档时清后台命令

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核 15 GiB）`

### 📥 User Query

> 几个成员同时调 bash 跑很重的命令，CPU 和内存都被占满。bash 工具能不能稍微做一点限制？选「按负载排队」：有余量就并行，超预算才排队；成员怎么跑命令不干预。

### 🛠 Changes Overview

**Scope:** `packages/shell/tool-shell`、`packages/space/space`、`scripts`、`docs`

**Key Actions:**

- **排队的门**（`load-gate.ts`）：命令跑着的时候量它整棵进程树的 CPU 和内存，按命令类别记峰值；到过 2 个核或 1 GiB 的类别算重。重命令启动前，已经有别的重命令在干活、机器又放不下它上一次的用量时排队，先到先走，最多等 120 秒。没量过的和轻的命令不排队。
- **真机读数**（`machine-load.ts`）：`ps` 量进程树，`os.cpus()` 两次读数算空闲的核，macOS 的可用内存读 `vm_stat`。整个 Host 进程共用一个门。
- **接进 bash**（`node-ports.ts`）：沙箱准备好之后、创建进程之前排队；排队时取消返回 `TOOL_ABORTED`，命令不启动；等过 1 秒以上在结果里写明等了多久。
- **停成员、归档**（`packages/space/space`）：停掉运行之后，把这个会话留在后台的命令和子智能体也停掉。原来只停运行，后台的测试、构建会一直跑下去，归档的 Space 里没有人会再收它们的结果。
- **守卫**：登记 `bash-load-gate-bounded`。

### 🧠 Design Intent (Why)

降优先级（包 A）只解决 CPU 上界面抢不到时间片的问题。几条测试同时跑，每条都按整机核数开进程，内存叠起来开始换页，这时只有少开几条才有用。

不按命令文本猜轻重：成员会跑什么命令猜不全，猜错了要么拦了轻命令、要么放过重命令。量实际用量的代价是每类命令第一次不受限，第二次起才排队。

没有别的重命令在干活时不看机器负载直接启动。否则用户自己开的程序占满机器时，Agent 的每条重命令都要白等两分钟。

几条规则是边量边定的：

- 「放得下」按上一次的峰值算，不是「还剩 1 个核就放」。试过后一种：一条用 3 个核的命令在跑，第二条马上被放行，6 个满载进程挤 4 个核。
- 「有重命令正在干活」不能直接看量到的数够不够重。刚启动的命令第一次量出来接近 0，几条互相抢核时每条也不到 2 个核，两种情况都会把下一条放进来。所以刚启动 30 秒内算在干活，之后用着 1 个核以上算在干活。
- 选「按负载排队」而不是固定串行，是用户定的：机器有余量时不耽误并行。也不通过环境变量给测试工具加并行度提示，成员怎么跑命令不干预。
- 停成员用 `stopByUser`，成员下一步会看到「用户停了这个后台任务」。只停某一次调用（带 `callId`）时不动后台命令。

### 实测（4 核 Linux）

先让门量一遍，再同时发起几条同样的命令：

| 命令 | 结果 |
|---|---|
| 每条 3 个满载进程，发 3 条 | 一条一条跑，第二条等 8 秒，第三条等 16 秒 |
| 每条 1 个满载进程，发 4 条 | 都不算重，同时启动 |

### Unverified & Leftovers（未验证与遗留）

- **未验证**：macOS 上没有跑过。`vm_stat` 的解析只用一段样例输出测过；macOS 的 `ps` 给的 CPU 是近期值、Linux 给的是进程启动以来的平均，两边「正在干活」的判断松紧可能不一样。建议在真机上让两三个成员同时跑测试，看第二条的结果里有没有 `Waited Ns before starting`。
- **未验证**：没有在真实的 Space 里点过「停止成员」和「归档」看后台命令有没有停，只有单元测试。
- **遗留**：排队中的命令在界面上和正在跑的一样，没有「排队中」的显示。
- **遗留**：量到的用量只在内存里，Host 重启后每类命令的第一次又不受限。
- **遗留**：Windows 上不排队（没有 `ps`，PowerShell 工具没接）。

### 📁 Files Modified

- `packages/shell/tool-shell/src/{load-gate.ts,machine-load.ts,node-ports.ts}`、`src/test/{load-gate.test.ts,node-ports.test.ts}`、`README.md`
- `packages/space/space/src/{members.ts,plugin.ts}`、`src/test/local-member-stop.test.ts`
- `scripts/perf-guards.json`
- `docs/design-docs/tool-system/agent-subprocess-runner-guidelines.md`、`docs/design-docs/多智能体协作/`、`docs/releases/feature-release-notes.md`
