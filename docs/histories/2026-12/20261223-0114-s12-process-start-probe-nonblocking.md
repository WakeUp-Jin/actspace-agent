## [2026-12-23 01:14] | Task: 查进程启动时间不再卡住进程，Host 里两次 PowerShell 同时做（性能清单 S12）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM）；量的机器是 GitHub 的 windows-latest runner（Windows Server 2025 Datacenter，4 核，16 GB，Node 22.24.0）和一台 macos-latest runner`

### 📥 User Query

> （在后续事项里选了 S12，做法选的是）不换查法，只改先后：不卡主进程，Host 里两次同时做。

性能清单里这一项原来写的要求：先不换查法，把第 1 次改成异步、第 2 和第 3 次同时做；改之前先量一次；改完要有一条在 Windows 上跑的用例，数 Host 就绪之前启动了几个子进程。

### 🛠 Changes Overview

**Scope:** `@actspace/session-persistence-jsonl`、`@actspace/host-lock`、`@actspace/agent-host`、`scripts/test/platform.test.mjs`，以及性能清单、技术债表、发布记录、两篇学习文档、三个包的 README。

**Key Actions:**

- **查进程启动时间多了一个不阻塞的问法。** `packages/session/session-persistence-jsonl/src/process-start.ts` 新增 `processStartedAtAsync(pid)`。要跑的命令、时限、怎么读输出抽成一个 `query(pid)`，同步的 `processStartedAt` 和它共用，两种问法不会给出不同的数。问本进程时，第一个答案回来之前的调用共用一次探测；探测失败的结果不留下，下一次再问会重新探测；同步的问法先拿到了答案，两边留的是同一个。
- **拿写入租约和核对 Host 身份改用它。** `SessionWriterLease.acquire` 默认用 `processStartedAtAsync`，传进来的 `processStartedAt` 选项可以返回 Promise。`verifyHostOwner`（`packages/host/host-lock/src/index.ts`）也改了。桌面主进程启动时的两次 PowerShell 都走这两个函数，不再卡住主进程。
- **Host 里的两次同时做。** `HostAdmin.open()` 第一行就问自己的启动时间，不等结果，接着去检查管理目录；后面拿管理租约时用的是这个答案。
- **用例。**
  - `process-start.test.ts` 加 5 条：两种问法跑同一条命令、同样的时限、同样地读结果；共用一次探测；失败不留；同步的先答；拿租约时不阻塞地问。
  - `process-start-probes.test.ts`（新）：对一个真的子进程，两种问法给出同一个数；它退出后都给不出。三个平台都跑。
  - `packages/host/host-lock/src/test/launcher-probes.test.ts`（新）：在子进程里包住 `child_process`，桌面端的启动锁和核对身份这两步没有同步启动任何子进程。
  - `scripts/test/platform.test.mjs` 加一条原生用例，用 `scripts/test/fixtures/child-process-trace-hook.cjs` 记下 Host 就绪之前启动的每个子进程。三个平台都断言：没有同步启动的；查自己的启动时间正好一次。Windows 上再断言：检查管理目录正好一次，它和查启动时间的时间段有重叠；其余的子进程只能是表里的三种后台探测（`pwsh` 的版本探测、两种沙箱后端的探测），每种最多一个。
- **性能守卫** `process-start-probe-nonblocking`，挂 6 条用例。
- **文档。** 性能清单：S12 行重写成「做了什么、还剩什么」，已完成表加一行，新增 S13（量的时候看到的另一件事）。技术债表「Windows 桌面体验」补一句。发布记录加一条。学习文档新建一篇、扩写一篇（见最后）。三个包的 README 写明两种问法各给谁用。

### 📊 量法和数据

都在 GitHub 的 `windows-latest` runner 上，机器是刚开机的。用一条临时分支 `cursor/s12-measure-4a5c`，工作流只在推这条分支时跑；量完分支已删，没有进 main，没有开 PR。时间单位是毫秒，写成「中位数（最小–最大）」。

**怎么量的**

- 构建放在另外的 runner 上，产物当制品发给量的机器。量的机器只装依赖、解包，每一步用 bash，量之前不启动 Windows PowerShell 5.1。「改动前」「改动后」只差三个包的构建产物（`session-persistence-jsonl`、`host-lock`、`agent-host` 的 `dist`），「改动前」是 `d6f24e575`。
- 启动的是没打包的真 Electron：`electron -r 钩子 apps/desktop`。钩子包住 `child_process` 的 `spawnSync`、`execFileSync`、`execSync` 和 `ChildProcess.prototype.spawn`，记每个子进程的命令、开始时刻、用时、是不是同步的；每 5 毫秒一个定时器，隔了 50 毫秒以上才响就记一次停顿；窗口的 `did-start-loading`、`did-finish-load` 和桌面端报就绪各记一个时刻。主进程启动 Host 时钩子把自己也带进去。
- 每次启动用全新的数据目录，PowerShell 7 的安装目录临时改名（和没有另装 7 的机器一样）。同一台机器上几种构建轮流启动。
- 机器之间的差别比这项改动大（Host 启动到就绪，不同机器的中位数差 1 秒以上），所以效果按机器算：每台机器「改后的中位数 − 改前的中位数」，再看这些差的中位数和范围。合在一起的中位数只用来看量级。

**第一、二轮：真的 Electron，改动前后对比**（[run 51107046747](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/51107046747)，临时分支的提交 `5478d6734`；[run 51110993519](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/51110993519)，`09c692ed1`）

第一轮 8 台，每台 9 次，改前和改后交替，先启动哪个各占一半。第二轮 12 台，每台 10 次，改前、改后、「先问」三种轮流（「先问」见下）。20 台机器 192 次启动都到了就绪。

每台从第 2 次启动算起，改前 68 次，改后 68 次：

| | 改前 | 改后 | 每台「改后 − 改前」（20 台） |
|---|---|---|---|
| 主进程被同步的子进程卡住 | 415（313–654） | 0 | |
| 启动画面的页面加载（开始加载到加载完） | 333（231–476） | 154（100–299） | −172（−271 到 −121），20 台都变快 |
| 主进程启动到启动画面加载完 | 593（423–797） | 419（287–619） | −162（−264 到 −115），20 台 |
| Host 里两次 PowerShell 占的时间段 | 375（272–519） | 234（167–379） | −140（−172 到 −103），20 台 |
| Host 进程启动到就绪 | 1862（1199–2536） | 1566（1085–3054） | −154（−401 到 −4），20 台 |
| 主进程启动到桌面端报就绪 | 3846（2839–5259） | 3451（2722–5494） | −143（−517 到 −65），20 台 |
| 四次 PowerShell 各自的用时加起来 | 780（592–1136） | 895（645–1388） | +105（49 到 159），20 台都变多 |

四次各自的用时，改前 190、198、181、236，改后 219、230、208、244。Host 里那两次在改后的 68 次里都有重叠，改前 0 次。同时跑的时候每一次慢一点，所以省下的（140）比其中一次的用时（200 上下）少。

开机后第一次启动，每台一次，改前 8 台、改后另外 8 台（不是同一批机器，只能看量级）：

| | 改前 | 改后 |
|---|---|---|
| 主进程被同步的子进程卡住 | 2458（1998–7658） | 0 |
| 启动画面的页面加载 | 2331（1893–7637） | 401（284–812） |
| 主进程启动到启动画面加载完 | 2932（2519–8531） | 1098（858–1489） |
| 第 1 次 PowerShell（开机后头一回） | 2162（1829–7518） | 2544（2178–4657） |
| 主进程启动到它启动 Host | 2872（2508–8552） | 3300（2895–5629） |
| 主进程启动到桌面端报就绪 | 7535（5740–12498） | 7784（6483–10372） |

启动画面早出来 1.8 秒上下，到就绪没有变快：主进程要等第 1 次有了结果才启动 Host。

Host 就绪之前启动的子进程，192 次里每次都有查自己的启动时间、检查管理目录、`pwsh` 的版本探测；另外 23 次（12%）里有 `wxc-exec.exe --probe`，5 次（3%）里有 `appcontainer.exe --probe`。后三种在后台做，就绪不等它们。

**「先问」**（只有第二轮；是在钩子里模拟的，产品里没有）：主进程一启动就先问自己的启动时间，不等到拿租约。12 台机器每台从第 2 次启动算起，「先问 − 改后」：主进程启动 Host 早 130（83 到 159），到桌面端报就绪早 115（23 到 232），12 台都是；启动画面加载完晚 32（23 到 68），12 台都是。开机后第一次（4 台，和上表不是同一批机器）：第 1 次 PowerShell 在主进程启动 63 毫秒时就开始，到就绪 7041（6313–8536）。这是一个取舍（就绪早 0.1 秒，启动画面晚 0.03 秒），没有放进这次改动，写在 S12 行里等用户定。

**开机后头一回启动 PowerShell 要多久**：两轮里 24 台空闲机器的第 1 次，按从小到大是 1829、1920、2057、2066、2103、2178、2220、2260、2264、2296、2423、2523、2565、2751、2816、2860、2908、3007、3067、4168、4309、4657、7518、8027。最后一台超了 8 秒的时限，`SessionWriterLease.acquire` 抛 `SESSION_WRITER_LOCKED`（「Cannot identify writer.」），那次启动没拿到租约。这条路径以前是读代码得出的，这次碰到了。时限这次没有动。

**照桌面端的做法、不启动 Electron**（第一轮，4 台，36 次启动，35 次成功，失败的就是上面超时的那次）：一个 Node 进程做主进程的那两步。每台从第 2 次算起，「改后 − 改前」：Host 启动到就绪 −139（−176 到 −115），两次占的时间段 −142（−173 到 −123），拿租约到核对完 −119（−172 到 −106）；主进程被卡住改前 431（352–527），改后 0。

**Host 单独启动，改后**（每轮 1 台，带 `--mock`）：开机后第一次，两次 PowerShell 在进程启动 0.38–0.40 秒时一起开始，一起用了 1.9 秒和 2.3 秒，就绪在 4.0 秒和 4.6 秒；之后每次 0.20–0.24 秒，就绪在 1.97–2.14 秒。

**第三轮：新加的原生用例在 Windows 和 macOS 上验**（[run 51114156249](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/51114156249)，`73977f77f`）

4 台 Windows，两台留着 PowerShell 7，两台把它藏起来。每台先换回改动前的三个包跑 3 遍，再换成改动后的跑 25 遍。

- 改动前：12 遍都失败，失败在「Host 就绪之前同步启动了子进程」。
- 改动后：100 遍都通过。查启动时间和检查管理目录 100 遍都有重叠；两次占的时间段，改前 428–483（每台第一遍是冷的，1.8–2.3 秒），改后 196–344（有一遍 438）。
- 就绪之前的其余子进程：`pwsh` 的版本探测 100 遍都有，`wxc-exec.exe --probe` 8 遍，`appcontainer.exe --probe` 5 遍，都在表里，没有表以外的。
- 这条用例最初写的是「Windows 上就绪之前最多 3 个子进程」。第二轮在 runner 上跑出来 4 个（多一个 `wxc-exec.exe --probe`），才改成逐个对上号。

macOS（1 台 `macos-latest`，只有改动后）：用例 5 遍都通过。Host 就绪之前的子进程是 `/bin/ps -p <pid> -o lstart=`（不阻塞，5–15 毫秒）和 seatbelt 的探测（不阻塞，18–27 毫秒）。真的 Electron 启动 3 次，主进程的三次探测都不阻塞（5–21 毫秒）。

**第四轮：实时扫描打开之后**（[run 51119059573](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/51119059573)，`54c6bb792`；[run 51120065674](https://github.com/WakeUp-Jin/actspace-agent/actions/runs/51120065674)，`ff4e56316`）

runner 的实时扫描默认关着，`C:\`、`D:\` 还被排除在外。工作流在量之前去掉排除、把实时扫描打开（`Set-MpPreference -DisableRealtimeMonitoring $false` 等，打开后 `Get-MpComputerStatus` 报 `RealTimeProtectionEnabled=True`）。所以机器上的文件都是关着的时候写的，一个也没被扫过。这不是真机的情形，下面的数只能当参考。

前两轮各有 4 台这样的机器。它们的数一开始很难看：Host 每次启动都在最开头停 11–17 秒，改动前后一样。第四轮查清了这是量法带来的：前面几轮每次启动之前都把三个包的构建产物重拷一遍，实时扫描开着时，刚写好的文件第一次被打开要等。所以前两轮那 8 台机器上 Host 的就绪时间不能用，下面只用第四轮的。

第四轮给钩子加了两样：包住 `fs.openSync`、`fs.readFileSync` 等同步的文件操作，用 `registerHooks` 给每个模块的查找和读取计时，超过 25 毫秒的记下路径。每轮 3 台打开实时扫描，1 台不动当对照。第一个 run 每次启动之前照旧重拷；第二个 run 先不拷启动 6 次，再重拷启动 4 次。Host 单独启动（用 runner 的 `node.exe`）和真的 Electron 各量一遍。

| 桌面端里的 Host，进程启动到就绪 | 文件没动过 | 每次启动之前重拷 |
|---|---|---|
| 实时扫描开着 | 2240（1659–2613），3 台 15 次 | 17843（14438–21513），6 台 27 次 |
| 关着 | 2212（2011–2292），1 台 5 次 | 2097（1849–2394），2 台 9 次 |

- **文件没动过时，实时扫描开着和关着一样快。** 到桌面端报就绪：开着 4935（3921–5332），关着 4535（4322–4634），差别在机器之间的差别以内（三台开着的机器各自的中位数是 4023、5009、5120）。四次 PowerShell 每次：开着 355（246–489），关着 288（255–344）。
- **重拷之后慢在哪。** Host 的事件循环在进程启动 0.1 秒左右停住，一停 15561（11763–17464）。时间都在 `fs.openSync` 上，而且只是重拷的那三个包里的七八个文件，每个 1.7 秒上下：`agent-host/dist/server.js`（它是 3.3 秒上下）、`uploads.js`、`admin.js`、`bootstrap.js`、`node-ports/artifact-store.js`、`session-persistence-jsonl/dist/jsonl-reader.js`、`storage.js`、`sync.js`。别的文件不慢。
- **用 `node.exe` 单独启动 Host，同样重拷，只慢 0.3–0.4 秒**（三台各自的中位数 2311 → 2586、3158 → 3543、3113 → 3524）。只有 Electron 自带的 Node 启动的 Host 才停十几秒。为什么差这么多没有查清。
- **文件一个都没扫过的第一次启动。** Host 单独启动，6 台：到就绪 17.0–24.9 秒，其中读模块文件 10.7–15.6 秒（关着实时扫描是 0.12–0.15 秒）。桌面端第一次启动，3 台（Host 的文件已经被前面的启动扫过）：主进程读自己的模块文件用了 18.0、20.9、23.4 秒，之后才启动第一个子进程、窗口才出来；到就绪 36.4、44.6、49.7 秒。
- **前两轮那 8 台里能用的。** 主进程和 Host 的文件都没扫过时的第一次启动，第二轮的 4 台 300 秒内都没到就绪：Host 超过了桌面端每次给它的 60 秒。这件事登记成 S13。

### 🧠 Design Intent (Why)

- **为什么不少启动一次。** 用户选的是「不换查法，只改先后」。四次里每一次问的都是租约判断身份要用的数，少问一次就是改租约的判断。
- **为什么留着同步的问法。** 还有三处在用：`HostAdmin.open` 核对留下来的持有人记录、`replaceHost` 的轮询、后台任务记进程。前两处只在数据目录里留着上一个 Host 的记录时走到；第三处牵到执行命令的顺序，不在这一项里。都写在 S12 行。
- **为什么两种问法共用 `query`。** 查的一方和被查的一方必须得到同一个数，否则租约会把活着的主人当成死的。命令和读法只写一处，再用一条真进程的用例把两种问法对一遍。
- **为什么 `HostAdmin.open` 先问、不等。** 拿租约时本来就要问，提前问只是让它和检查管理目录同时跑。问不到的话结果不留下，拿租约时重新问，和原来一样失败或成功。
- **为什么用例不比总数。** 就绪之前的后台探测有时赶在就绪之前、有时在之后，总数不稳定。逐个对上号之后，多出一个表以外的子进程就失败，而后台探测来早来晚不影响。
- **为什么不把「先问」放进来。** 它让启动画面晚 0.03 秒，换就绪早 0.1 秒，是取舍；而且量的是钩子里模拟的，不是产品里的实现。

### Unverified & Leftovers（未验证与遗留）

- **没有在真机上量。** 都是 GitHub 托管的虚拟机，4 核，实时扫描关着。真机上的效果没有量过。
- **实时扫描开着的数只是参考。** 是 runner 上量之前才打开的，文件都没被扫过；真机上文件是解压时写的。S13 写了要在真机上先量什么。
- **Electron 自带的 Node 打开刚写的文件为什么比 `node.exe` 慢这么多，没有查清。**
- **开机后第一次启动，改前和改后不是同一批机器。** 每台机器只有一个「第一次」。「到就绪没有变快」是从各 8 台的中位数和范围看的，不是配对比较。
- **macOS 只有一台 runner、只有改动后。** 没有对比。macOS 上一次 `ps` 只要 5–15 毫秒，预期看不出差别。
- **执行命令时的那一次没有量。** Windows 上 `pwsh` 工具每启动一条命令，Host 都同步启动一次 PowerShell 查那个进程的启动时间。这是读代码看到的，耗时是照启动时的数估的。
- **第 1 次的 8 秒时限没有动**，超时后的提示还是「数据目录正在使用中」。
- **本地的启动预算用例是红的，和这次改动无关。** `scripts/test/platform.test.mjs` 里「桌面主进程启动时加载的代码不超过预算」在 main 上从 #249 合并起就超了（1,087 KB，预算 1,068 KB）。这次改动让主进程多加载约 2 KB。
- **工作流的日志 GitHub 默认留 90 天**，上面的链接之后会打不开。量的脚本没有留在仓库里，量法写在上面。
- 本地跑过：`pnpm typecheck`、`pnpm lint`、`pnpm test:changed --base origin/main`（26 个单元通过）、`pnpm check:perf-guards`、`check:guard-data`、`check:docs`、`check:current-docs`、`check:hot-path-reads`、`check:scale-tests`、`check:packages`、`check:test-suite`。

### 📚 学习沉淀

- 新建 `docs/learnings/2026-12/launch-timing-must-not-rewrite-files.md`：对比两份构建的启动时间，别在每次启动之前重拷文件；实时扫描开着时，量到的是扫描。
- 扩写 `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md`：8 秒的时限在空闲机器上也撞到了（24 台里 1 台）。
- 没有单独写的两件：几个进程的记录合在一起汇总时，子进程的编号要带上进程号（第一轮一次启动里有两个 Host，编号撞了，第二轮改成按进程号分）；Windows 上 `cpSync` 拷到一个已经存在的目标上报过 `ESRCH`，换成了 `copyFileSync`。都只踩了一次。

### 📁 Files Modified

- `packages/session/session-persistence-jsonl/src/process-start.ts`
- `packages/session/session-persistence-jsonl/src/writer-lease.ts`
- `packages/session/session-persistence-jsonl/src/test/process-start.test.ts`
- `packages/session/session-persistence-jsonl/src/test/process-start-probes.test.ts`
- `packages/session/session-persistence-jsonl/README.md`
- `packages/host/host-lock/src/index.ts`
- `packages/host/host-lock/src/test/launcher-probes.test.ts`
- `packages/host/host-lock/README.md`
- `packages/host/agent-host/src/admin.ts`
- `packages/host/agent-host/README.md`
- `scripts/test/platform.test.mjs`
- `scripts/test/fixtures/child-process-trace-hook.cjs`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/learnings/2026-12/launch-timing-must-not-rewrite-files.md`
- `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md`
- `docs/learnings/README.md`
- `docs/histories/2026-12/20261223-0114-s12-process-start-probe-nonblocking.md`
