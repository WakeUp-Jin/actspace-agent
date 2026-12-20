## [2026-12-20 11:30] | Task: PowerShell 探测的时限按第一次启动来定，超时不再报成没装

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm；量测在 GitHub 的 Windows runner 上`

### 📥 User Query

> （在后续事项里选了这一项）Windows 上 PowerShell 5.1 那组用例偶发失败，单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/shell/tool-pwsh`（探测、插件挂载、用例）和对应文档。

**Key Actions:**

- **探测时限 5 秒改成 20 秒**：`interpreter.ts` 的 `probeVersion` 把解释器启动一次读版本，时限提成常量 `PROBE_TIMEOUT_MS`，旁边写了量到的数。只试一次，不重试。
- **探测失败和没装分开**：已安装的解释器启动不了或超时，`probeVersion` 抛 `PowerShellProbeError`，消息里有路径和原因（如 `…\powershell.exe could not be checked: timed out after 20000ms.`）。`discoverPowerShell` 记下失败、接着看下一个候选：后面选上了别的，第一条失败原因写进它的 `fallbackReason`；一个都没选上，抛 `PowerShellProbeError`，消息是所有失败原因。一个都没安装时照旧返回空。
- **不可用时的提示跟着分开**：`plugin.ts` 挂载时接住 `PowerShellProbeError`，工具照常登记，调用返回 `CAPABILITY_UNAVAILABLE`，提示是「PowerShell is unavailable: <哪个解释器、为什么> ActSpace checks again the next time it starts.」，不再建议安装。没安装时的提示不变。其他异常照旧抛出，不会被当成探测失败。
- **Windows 用例的时限**：`pwsh.windows.test.ts` 里每条用例和 `beforeAll` 的时限统一成 60 秒（原来 12～20 秒），两处等输出的 `vi.waitFor` 从 8 秒改成 30 秒。两组用例在 `beforeAll` 里找解释器时，探测时限用 45 秒，不跟产品的 20 秒。
- **新用例**：`lifecycle.test.ts` 加两条。一条测 `discoverPowerShell` 在探测失败时改选、全部失败、非探测异常三种情况。另一条测 `probeVersion` 怎么把启动结果分成可用、不是 PowerShell、探测失败三类：`probeVersion` 多了一个可以换掉「启动进程」那一步的参数，用例传假的启动结果进去，不真的起进程，三个系统上都跑；它还断言默认时限不低于 20 秒。新增 `probe-failure.test.ts`，把 `discoverPowerShell` 换成假的，测插件挂载后三处（服务的 `unavailableReason`、权限拒绝、执行失败）给出的提示。`pwsh.windows.test.ts` 末尾加一条只在 Windows 上跑的，用 1 毫秒时限探测系统自带的 PowerShell，断言报的是探测超时。
- **文档**：`packages/shell/tool-pwsh/README.md` 和 `agent-windows-shell.md` 写明时限、冷启动的数、探测失败和没安装的区别；技术债表「Windows 桌面体验」加一条遗留；新增一篇学习文档；发布记录加 2026-12-20 的一条问题修复。

### 🧠 Design Intent (Why)

起因是 CI 上 `pwsh.windows.test.ts` 的「PowerShell 5.1」一组两天里红了 4 次（Windows 任务跑完 85 次）：3 次是 `beforeAll` 里 `discoverPowerShell` 返回空，1 次是探测过了、第一条用例撞了 15 秒时限。当时只能从耗时推断是探测超时。这不只是测试的事：产品里探测超时，这次挂载就没有 `pwsh`，调用时还建议用户去安装。

**先量再改。** 在一条临时分支上加了一个 workflow（[运行记录](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/50568213351)，提交 `305db076e`，分支量完已删），矩阵开 24 台全新的 `windows-latest`（镜像 `win25-vs2026 20261213.340.1`，4 核 16 GB，Node 22.24.0）。每台只检出量测脚本，用 bash 直接起 Node，Node 按 `probeVersion` 的同一组参数启动 PowerShell 并计时；在这之前任务里没有步骤启动过 PowerShell。4 种负载各 6 台，一半先量 5.1、一半先量 7。顺序是：起负载，等 3 秒，第一次探测，第一段脚本，再探测 3 次，第二段脚本；停掉负载后再探测 3 次。单位秒：

| 负载 | 5.1 第一次探测 | 5.1 之后的探测 | 5.1 第一段脚本 | 5.1 第二段脚本 | 7 第一次探测 |
|---|---|---|---|---|---|
| 空闲 | 1.6～4.6（中位数 2.0） | 0.14～0.25 | 0.8～0.9 | 0.3～0.4 | 0.30～0.36 |
| 4 个进程占满 CPU | 2.0～2.7（2.3） | 0.33～0.55 | 1.3～1.6 | 0.65～0.92 | 0.7～0.9 |
| 2 个进程连续写小的 `.js` 文件 | 3.3～7.3（5.5） | 0.14～0.29 | 2.6～4.5 | 0.3～0.65 | 0.3～1.0 |
| 两样同时 | 4.5～10.2（6.0） | 0.35～0.91 | 3.5～6.0 | 0.8～1.2 | 1.1～2.7 |

24 台里 6 台的 5.1 第一次探测超过 5 秒，全在写文件的两种负载下。停掉负载后 5.1 的探测是 0.12～0.34 秒。全部 432 次启动没有一次退出码不是 0。慢的只是开机后的头一两次启动，和 CI 上的失败对得上：Windows 任务刚装完依赖、构建完，同一步里并行跑着另外几个包的测试。为什么第一次这么慢没有查。

几处取舍：

- **为什么是 20 秒**：量到的最坏是 10.2 秒，时限取它的两倍左右。用户的机器可能比 4 核 runner 慢，但再往上加，解释器真的卡死时 Host 启动要白等的时间也跟着涨（见遗留）。
- **为什么不是「超时后重试一次」**：第一次被杀掉之后，第二次能快多少没有量过；而放宽时限在解释器正常时不多花一毫秒，也少一条分支。
- **为什么用异常而不是改返回值**：`discoverPowerShell` 的返回值（选中的解释器或空）别处在用，包括 `scripts/test/platform.test.mjs`。「装了但这次没通过」原来和「没装」是同一个空值，现在单独抛出来，调用方不处理就会看到原因，不会再悄悄当成没装。
- **没有改 `@actspace/sandbox`**：它的 `run()` 本来就在结果里带 `error`（启动失败的原因，或 `timed out after …ms`），nono 后端也是把这段文字直接放进不可用原因。这里沿用同一个约定。
- **退出码非 0、输出不是版本号的候选照旧跳过**，不算探测失败：那是「这里放的不是一个能用的 PowerShell」，给安装建议是对的。
- **用例时限统一 60 秒**：每条用例都要真的启动 PowerShell，第一段脚本量到过 6 秒，原来 8 秒的等待和 15 秒的用例时限都贴着这个范围。统一成一个宽的数，比逐条估要稳；正常情况下用例还是一两秒跑完。
- **两组执行用例找解释器时等 45 秒**：这两组测的是执行（引号、退出码、取消、后台输出），不是产品愿意等多久。CI 上有一次是探测通过之后第一条用例撞了 15 秒时限，而量测里第一段脚本最慢只有 6 秒，说明 runner 偶尔比量测时更慢；让这两组跟着产品的 20 秒，机器慢一次就红一次，和被测的改动无关。产品的默认时限由 `lifecycle.test.ts` 里「不低于 20 秒」的断言守着，`scripts/test/platform.test.mjs` 仍按产品的默认值探测。
- **超时用例放在文件最后**：它会在 Windows PowerShell 启动到一半时把它停掉，不能排在前面那些真实启动之前。

### Unverified & Leftovers（未验证与遗留）

- **验证**：`packages/shell/tool-pwsh` 的用例在本地 Linux 上 25 条通过、14 条跳过（跳过的是只在 Windows 上跑的）。对 `interpreter.ts` 和 `plugin.ts` 做过变异检查，19 种改法每一种都有用例失败。`discoverPowerShell` 7 种：把别的异常也当探测失败、不记失败、不记 `fallbackReason`、失败后不看下一个、全部失败时返回空、只报第一条失败、抛普通的 `Error`。`probeVersion` 6 种：启动结果带 `error` 也不抛、抛出后被自己的 `catch` 吞掉、不用传进来的时限、默认时限改回 5 秒、退出码非 0 也接受、消息里不带路径。`plugin.ts` 6 种：把别的异常也当探测失败、不接探测失败、提示换回安装建议、登记工具时不传原因、服务上的原因还是安装建议、`registerTools` 忽略传进来的原因。`pnpm check:packages`、`pnpm check:docs`、`pnpm run gen:contract-matrix --check`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`biome lint` 通过。
- **未验证**：本地没有 Windows，`pwsh.windows.test.ts`（含新加的超时用例）只能看 PR 上 Windows 的 `build` 任务。20 秒够不够，也只有 24 台同一种 runner 的数，没有在机械硬盘、装了第三方杀毒软件或只有 Windows PowerShell 5.1 的真机上量过。
- **说不上「修好了」的地方**：原来的失败大约 20 次里 1 次，PR 上 CI 绿几次证明不了什么；依据是新时限约是量到的最坏情况的两倍。
- **遗留一：Host 启动要等探测做完。** 探测在插件挂载时做，主 Agent 的挂载在 Host 报就绪之前。只有 5.1 的机器上，开机后第一次启动 ActSpace 要多等这 2～10 秒（改之前也等，只是到 5 秒就放弃）。解释器真的卡死时，每个能启动的候选最多等 20 秒，一般是 7 和 5.1 两个，共 40 秒；桌面端等 Host 就绪的上限是 60 秒。探测失败后这次挂载一直没有 `pwsh`，要到下次挂载（改了 Harness 组成，或重启）才重新探测。可以改成挂载时不等探测、失败后隔一段时间重试，已登记到技术债表。
- **遗留二：`scripts/test/platform.test.mjs`** 在文件顶层 `await discoverPowerShell()`。所有已安装的解释器都探测失败时，它现在会在顶层报错（带原因），原来是拿到空值后在后面的断言里失败。没有改。
- **遗留三：技术债表里原来那一条**在 [#189](https://github.com/WakeUp-Jin/actspace-agent/pull/189) 的分支上（「测试 / 偶发失败」的第一条），`main` 上还没有。两个 PR 都合并后要把那一条删掉。

### 📚 学习沉淀

- 新增 `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md`：给「启动一个程序」定时限，要用它在这台机器上第一次启动的耗时；启动过一次之后再量，量不到这个数。

### 📁 Files Modified

- `packages/shell/tool-pwsh/src/interpreter.ts`
- `packages/shell/tool-pwsh/src/plugin.ts`
- `packages/shell/tool-pwsh/src/test/lifecycle.test.ts`
- `packages/shell/tool-pwsh/src/test/probe-failure.test.ts`（新增）
- `packages/shell/tool-pwsh/src/test/pwsh.windows.test.ts`
- `packages/shell/tool-pwsh/README.md`
- `docs/design-docs/tool-system/agent-windows-shell.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md`（新增）
- `docs/learnings/README.md`
- `docs/releases/feature-release-notes.md`
