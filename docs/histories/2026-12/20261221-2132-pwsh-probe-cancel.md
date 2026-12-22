## [2026-12-21 21:32] | Task: PowerShell 探测做成可以取消

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）；Windows 上的数在 GitHub 的 windows-latest runner 上量（镜像 windows-2025-vs2026 20261207.648，4 核，Node 22）`

### 📥 User Query

> （在后续事项里选了这一项）PowerShell 探测做成可以取消：退出 Host、卸载插件、取消调用时不再等探测的子进程。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/sandbox/sandbox`（`types.ts`、`node-ports.ts` 和测试）、`packages/core/tool-runtime`（`permission/types.ts`、`prepared-execution.ts` 和测试）、`packages/shell/tool-pwsh`（`interpreter.ts`、`plugin.ts` 和测试）、`scripts/perf-guards.json`、文档。

**原来的情况**（技术债表 2026-12-20 那条登记的）：`pwsh` 插件挂载时在后台启动 PowerShell 查版本，这个子进程停不下来。

- Host 进程要等它结束才能退出，每个候选最多 20 秒，桌面端等 15 秒后强杀 Host。
- 调用在等探测时被取消，要到探测结束才返回。
- 卸载插件时有调用在等探测的，卸载要等这个调用返回。

**Key Actions:**

- **`@actspace/sandbox`**：`SandboxHostPort.run`（探测用的、带时限的那个）多一个可选的 `signal`。信号触发时用和超时同一条路停掉进程（POSIX 杀整个进程组；Windows 没有作业对象时异步执行 `taskkill /T /F /PID`），结果带 `error: "cancelled"`。信号在启动前已经触发的，不启动进程。进程结束后不再监听这个信号。
- **`@actspace/tool-runtime`**：`ResourceExtractionContext` 多一个 `signal`，是这次调用的取消信号。准入时和执行前复核时两次取资源都带。
- **`@actspace/tool-pwsh`**：
  - `discoverPowerShell` 多第四个参数 `signal`：交给每个候选的探测；信号触发之后不再试下一个候选。
  - `probeVersion` 的参数顺序改成 `(candidate, signal?, timeoutMs, run)`，把 `signal` 交给 `run`。被停掉的候选报成 `PowerShellProbeError`（`… could not be checked: cancelled.`）。
  - 插件多一个 `AbortController`，卸载的第一步就触发它，探测带着它的信号。信号触发之后，不管探测返回了什么，都回答「插件已卸载」，不创建执行器。
  - `extractResources` 等探测时带上调用的取消信号（`unlessCancelled`）：调用被取消就抛 `TOOL_ABORTED`，这次调用记成已取消。探测不停，结果留给后面的调用。
- **测试**（新加 9 条，其中 1 条只在 Windows 上跑）：
  - `sandbox/src/test/node-ports.test.ts`：启动一个真的进程（睡 60 秒，时限 120 秒），取消后结果是 `cancelled`、进程不在了；自己结束的那次 `run` 之后信号上没有留下监听。
  - `sandbox/src/test/taskkill.test.ts`：Windows 那条路（替换掉 `spawn` 和 `execFile`）取消时调了一次 `taskkill /T /F /PID`；信号已经触发的不启动进程。
  - `tool-runtime/src/test/runtime.test.ts`：两次取资源都拿到信号；合同等着的时候调用被取消，这次调用以 `aborted` / `TOOL_ABORTED` 结束，`execute` 没有被调用。
  - `tool-pwsh/src/test/lifecycle.test.ts`：信号触发后不试下一个候选、每个探测都拿到信号；`probeVersion` 把信号交给 `run`，被停掉的报成探测失败。
  - `tool-pwsh/src/test/probe.test.ts`：卸载时探测被停（两种：被停的探测抛错、返回空），卸载 1 秒内完成，在等的调用以 `CAPABILITY_UNAVAILABLE` 被拒绝、不请求审批、不创建执行器；被取消的调用 1 秒内以 `TOOL_ABORTED` 返回，探测的信号没有触发，下一次调用拿到探测结果，探测总共只跑一次。
  - `tool-pwsh/src/test/pwsh.windows.test.ts`（只在 Windows 上跑）：让真的 `powershell.exe` 记下自己的进程号然后睡 120 秒，取消探测后它不在了。
- **登记**：守卫 `pwsh-probe-cancel`；性能清单已完成表加一行；技术债表那条去掉「不能取消」、补上量到的数和还没做的；`tool-pwsh`、`sandbox` 的 README，Windows 命令执行和工具权限模型两份设计文档；发布记录 2026-12-21 加一条问题修复。

### 📊 量法和数据

**新用例在旧代码上失败。** 先写用例，在改产品代码之前跑：`sandbox` 失败 2 条（真进程那条拿到的是 `timed out after 20000ms`，不是 `cancelled`；替换进程那条 `taskkill` 没有被调用），`tool-runtime` 失败 1 条（两次取资源拿到的是 `[undefined, undefined]`），`tool-pwsh` 失败 5 条（探测被调了两次；信号没有交给 `run`；卸载两条、取消一条都一直等着）。改完之后：`sandbox` 75 条通过、4 条跳过，`tool-runtime` 118 条通过，`tool-pwsh` 37 条通过、15 条跳过（跳过的都是只在 Windows 上跑的）。

**反向核对 17 处。** 每次只改坏一处，每一处都让至少一条用例失败：

| 文件 | 改坏成 | 失败的 |
|---|---|---|
| `node-ports.ts` | 信号已触发时照样启动进程 | 替换进程那条（启动了进程） |
| `node-ports.ts` | 不监听取消 | 两条新用例，真进程那条在 30 秒上超时 |
| `node-ports.ts` | 取消时杀进程、不记原因 | `error` 是空的 |
| `node-ports.ts` | 取消时记原因、不杀进程 | 两条新用例 |
| `node-ports.ts` | 进程结束后不摘掉监听 | 数监听的那句断言 |
| `interpreter.ts` | 探测不带信号 | 「每个探测都拿到信号」 |
| `interpreter.ts` | 信号触发后接着试下一个 | 探测被调了两次 |
| `interpreter.ts` | `run` 不带信号 | 「把信号交给 `run`」 |
| `plugin.ts` | 探测不带卸载的信号 | 3 条 |
| `plugin.ts` | 卸载时不触发信号 | 4 条，包括原有的两条卸载用例 |
| `plugin.ts` | 被停的探测抛错时照旧回答「一分钟后再试」 | 卸载那条（抛错的那种） |
| `plugin.ts` | 先看「没找到」，再看「已卸载」 | 卸载那两种 |
| `plugin.ts` | 等探测时不看调用的信号 | 取消那条一直等着 |
| `plugin.ts` | 等完不摘掉监听 | 数监听的那句断言 |
| `plugin.ts` | 取消时抛普通的 `Error` | 状态成了 `failed` / `TOOL_EXECUTION_FAILED` |
| `prepared-execution.ts` | 准入时不带信号 | `[undefined, false]` |
| `prepared-execution.ts` | 复核时不带信号 | `[false, undefined]` |

**Linux 上整条链路**（4 核云端机器）。临时改一处源码，让 Linux 也去探测一个永远不回答的假 `pwsh.exe`（一个只会睡的脚本），照桌面端的启动命令把 Host 启动起来，探测开始 1 秒后断开管道，量到 Host 进程退出用了多久。每种 5 次。量完改动已撤掉，没有进提交。

| | 断开到 Host 退出 | 退出后探测的进程 |
|---|---|---|
| 改前，探测卡住 | 18,960–18,966 毫秒（20 秒时限剩下的部分） | 不在了 |
| 改后，探测卡住 | 41–43 毫秒 | 不在了 |
| 改后，不探测（对照） | 40–42 毫秒 | — |

启动到就绪三种都是 0.95–1.0 秒。

**Windows 上整条链路**（[run 50809316956](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/50809316956)，临时分支 `cursor/pwsh-cancel-measure-4a5c` 的提交 `0f53b056c`，量完分支已删）。

8 台 `windows-latest` 的机器：改前、改后 × 只有 Windows PowerShell 5.1、另装了 PowerShell 7 × 各 2 台。「改前」是把 `tool-pwsh`、`sandbox`、`tool-runtime` 三个包的 `src` 换回 `main` 的 `31285b8a`。「只有 5.1」是把 PowerShell 7 的安装目录临时改名。每台照桌面端的启动命令启动 Host 10 次（多一个 `--mock`，每次一个全新的数据目录），像桌面端退出那样断开管道，量到 Host 进程退出用了多久：

- 「探测正常，就绪后马上退出」6 次：Host 一报就绪就断开，这时探测多半还在跑。
- 「探测结束之后再退出」2 次：就绪后等 8 秒再断开。
- 「探测卡住」2 次：两份代码都临时改一处，让探测启动的 PowerShell 记下自己的进程号然后睡 300 秒；它启动 1 秒后断开。

时间是毫秒，写成「中位数（最小–最大）」，每格是两台机器合在一起。

| | 探测卡住（4 次） | 探测正常，就绪后马上退出（12 次） | 探测结束之后再退出（4 次） |
|---|---|---|---|
| 改前，只有 5.1 | 18,718（18,534–18,878） | 185（134–233） | 72（53–85） |
| 改后，只有 5.1 | 117（96–136） | 140（97–229） | 67（50–87） |
| 改前，另装了 7 | 38,847（38,714–38,899） | 330（304–345） | 99（77–100） |
| 改后，另装了 7 | 114（95–132） | 156（103–247） | 81（54–94） |

80 次启动退出码都是 0，没有一次要靠量的脚本强杀，退出后探测的 PowerShell 都不在了。改前另装了 7 的「探测卡住」里，两个候选都被启动过：第一个等到 20 秒的时限，接着启动第二个，又等 20 秒。

每台机器单独的数（就绪时间是 10 次的中位数，看得出机器快慢差多少）：

| 机器 | 启动到就绪 | 就绪后马上退出 | 探测结束之后再退出 | 探测卡住 |
|---|---|---|---|---|
| 改前，只有 5.1，第 1 台 | 3025 | 221（211–233） | 85 / 78 | 18,534 / 18,781 |
| 改前，只有 5.1，第 2 台 | 1811 | 140（134–158） | 65 / 53 | 18,654 / 18,878 |
| 改后，只有 5.1，第 1 台 | 1772 | 119（97–135） | 50 / 57 | 100 / 96 |
| 改后，只有 5.1，第 2 台 | 2841 | 176（145–229） | 76 / 87 | 134 / 136 |
| 改前，另装了 7，第 1 台 | 2586 | 330（318–345） | 77 / 98 | 38,859 / 38,835 |
| 改前，另装了 7，第 2 台 | 2633 | 330（304–339） | 100 / 100 | 38,899 / 38,714 |
| 改后，另装了 7，第 1 台 | 3191 | 167（153–247） | 94 / 91 | 127 / 132 |
| 改后，另装了 7，第 2 台 | 2186 | 118（103–168） | 54 / 70 | 101 / 95 |

### 🧠 结论

- **PowerShell 卡住时，Host 退出从 18.7 秒（只有 5.1）、38.8 秒（另装了 7）变成 0.11–0.12 秒。** 桌面端退出时等 Host 15 秒，等不到就强杀（`apps/desktop/src/main/service.ts` 的 `stop`），所以原来这种情况下退出应用要等满 15 秒。这一句是读代码得出的，没有用真的桌面端量。
- **探测正常时，就绪后马上退出也快了，另装了 7 的机器上看得清楚：0.33 秒 → 0.16 秒，两边的范围不重叠。** 原来要等两个候选里选中的那个启动完，现在直接结束它。
- **只有 5.1 时是 0.19 秒 → 0.14 秒，这个差别不能算数。** 两边的范围重叠，每组只有 2 台机器，而机器之间的差别（快的那台就绪 1.8 秒，慢的 3.0 秒）和这个差别一样大。按机器快慢配对看，快的两台是 140 → 119，慢的两台是 221 → 176，方向一致，但只有这两对。
- **取消探测不是不花时间。** 改后「就绪后马上退出」比「探测结束之后再退出」还慢 0.07 秒左右，花在结束那个 PowerShell 上（Windows 上要另外启动一次 `taskkill`）。
- **真的安装包里，「就绪后马上退出」大概还要等别的探测，这一点没有量。** 量的机器上没有沙箱组件（`wxc-exec.exe`、`appcontainer.exe` 要另外构建）。安装包里有，Host 就绪后会在后台启动这两个探测，上一次量到 `appcontainer.exe --probe` 要 0.23–0.39 秒（`20261221-1621-pwsh-probe-windows-measure.md` 第三轮）。它们还不能取消。

### 🧠 Design Intent (Why)

- **为什么卸载时要把 PowerShell 结束掉，而不是只是不等它。** 子进程还在，Host 的事件循环就不空，进程退不出去。「不等」只能让卸载返回，解决不了退出。
- **为什么调用被取消时探测不停。** 探测是这个插件所有调用共用的：同时到的调用等的是同一次，选中的解释器要用到卸载。因为一个调用被取消就停掉，别的调用要么跟着失败，要么重新启动一次 PowerShell。
- **为什么取消时抛 `ToolRuntimeError`（`TOOL_ABORTED`）。** 取资源阶段抛普通的错误，Runtime 记成执行失败（`TOOL_EXECUTION_FAILED`），模型和界面看到的是「失败」而不是「已取消」。
- **为什么改 `probeVersion` 的参数顺序。** `discoverPowerShell` 的 `probe` 参数默认就是 `probeVersion`。信号排在第二位，两边的签名对得上，默认值不用包一层。包一层的话，「把信号传下去」这一行只有 Windows 上才会执行，Linux 上的用例都传自己的假探测，去掉信号一条也不会失败。现有的 6 处测试调用跟着改了参数位置。
- **为什么信号触发之后一律回答「插件已卸载」。** 被停掉的探测返回什么都不说明这台机器装没装 PowerShell。这是一处行为变化：原来探测在卸载之后结束、而且一个都没找到时，回答的是安装建议。
- **`runBounded` 里留着「信号已经触发就不启动」。** `probeVersion` 在调 `run` 之前要先等 `realpath` 和 `stat`，卸载可能正好落在这中间；给已经触发的信号加监听是不会被调用的。
- **`unlessCancelled` 没有「信号已经触发」的分支。** Runtime 在调 `extractResources` 之前刚同步检查过信号。就算落进这个缝里，最坏也只是像原来一样等到探测结束。
- **为什么登记性能守卫。** 这一项来自技术债表，不是性能清单，但它的效果是退出时间。守卫清单保证这 6 条用例以后不会被悄悄删掉或跳过。
- **为什么写发布记录。** PowerShell 卡住时退出应用要等 15 秒、点停止不生效，是用户看得到的。2026-12-20 那条也写过同一个探测。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - Windows 上只在 GitHub 托管的虚拟机上量过，杀毒软件的实时扫描关着，没有沙箱组件。实时扫描开着的真机、带沙箱组件的安装包都没有量。
  - 没有启动真的 Electron。量的是断开管道之后 Host 退出的时间；桌面端退出时先发 `host.shutdown` 再断开管道，这条路没有单独量。
  - 每组只有 2 台机器。「探测卡住」的差别是几百倍，不受影响；「探测正常」的差别见上面的结论。
  - 卸载正好落在 `realpath` / `stat` 和启动进程之间的情况，只有替换掉进程的那条用例覆盖，没有用真进程复现。
  - `pwsh.windows.test.ts` 新加的那条只在 Windows 上跑，本地是跳过的，要看 PR 的 Windows CI。
- **遗留**：
  - 沙箱后端自己的探测还不能取消：`appcontainer.exe --probe` 最多 15 秒（失败后的 `--cleanup` 5 秒），`wxc-exec.exe --probe` 5 秒，nono 两次各 3 秒，seatbelt 3 秒。探测还在跑的时候退出 Host，要等它结束或超时。已登记在技术债表「Windows 桌面体验」。
  - Host 被强杀时（桌面端 15 秒后的那一下，或者进程自己崩了），正在启动的 PowerShell 没有人去结束。
  - `forceTerminate`（宿主要强制清理插件启动的进程时调用）只停执行器里的命令，不停探测，没有改。原有的一条用例钉着它在探测期间什么也不做。
  - 取资源阶段抛的普通错误，即使调用的信号已经触发，也记成 `TOOL_EXECUTION_FAILED`；执行阶段同样的情况记成 `TOOL_ABORTED`。这是原来就有的不一致，没有动。
  - 测试文件不在各包的类型检查范围里（`tsconfig.json` 排除了 `src/test`）。用临时的配置把三个包的测试查了一遍：这次加的代码没有类型错误；`tool-pwsh` 的 `lifecycle.test.ts` 和 `pwsh.windows.test.ts` 里原来就有 5 处，`sandbox` 的测试里有 2 处，没有动。
  - 工作流的日志 GitHub 默认留 90 天，上面的链接之后会打不开。量的脚本没有留在仓库里，量法写在上面。
- **跑过的检查**：`pnpm check:perf-guards`、`check:docs`、`check:current-docs`、`check:guard-data`、`check:hot-path-reads`、`check:scale-tests`、`check:packages`、`pnpm lint`、三个包的 `typecheck`、`pnpm test:changed --base origin/main`。

### 📚 学习沉淀

- 扩写了 `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`，加第 5 节「测『提前停下来』：兜底的那条路要比这条用例活得久」。真进程那条用例的第一版时限是 20 秒，把实现改成「取消只记原因、不杀进程」，进程到 20 秒被时限杀掉，结果里的原因还是 `cancelled`；CI 给每条用例 25 秒，它照样通过（改坏之后重跑确认过，20.0 秒通过）。
- 没有新建学习文档。「接线写在只有一个平台才执行的默认参数里，测试够不着」记在上面 Design Intent 里。
