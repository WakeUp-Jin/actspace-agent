## [2026-12-20 23:22] | Task: `pwsh` 插件挂载不等 PowerShell 的版本探测

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了这一项）PowerShell 版本探测挪到 Host 就绪之后（只有 Windows PowerShell 5.1 的机器上，现在首次启动要多等 1.6–10.2 秒）。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/shell/tool-pwsh`（插件挂载、权限契约、用例）、性能守卫和对应文档。

**Key Actions:**

- **挂载不等探测**：`plugin.ts` 的 `apply` 原来先 `await discoverPowerShell()`，拿到结果才登记工具。现在先登记工具，探测放到后台开始。Windows 上列不列出 `pwsh` 照旧只看 Host 有没有给进程权限。
- **调用在审批前等探测**：登记的权限契约和执行器改成一层壳（`registerTools`）。`extractResources` 等探测结束，再交给 `permissionContract(shell)`；`evaluate` 和 `execute` 用同一次探测的结果。没选上解释器时照旧是 `CAPABILITY_UNAVAILABLE`。
- **共用一次探测，没选上时 1 分钟后重试**：新增 `interpreterProbe`。同时到的调用等同一次探测。选中的解释器用到插件卸载，不再探测。没选上（没安装、探测失败、探测出了意料之外的错误）时，结果从探测结束起保留 1 分钟，之后的下一次调用重新探测并等它结束。探测失败的提示结尾从「ActSpace checks again the next time it starts.」改成「Try again in a minute.」。
- **卸载**：卸载不等探测。探测在卸载之后才结束的，不创建执行器，在等它的调用以 `CAPABILITY_UNAVAILABLE` 被拒绝（「the pwsh tool was unloaded while PowerShell was starting」），不去请求审批。
- **进程控制**：`grant.onProcesses` 原来在选中解释器之后交执行器本身。现在挂载时交一次，交的是一个用到时才去找执行器的控制；没选上解释器时它什么都不做。
- **意料之外的探测错误**：原来让挂载失败。挂载现在不等探测，所以改成调用以这个错误失败，不报成 PowerShell 不可用。
- **服务和常量**：`PwshToolsService` 去掉 `interpreter`、`unavailableReason`，它们不在 `publicSurface` 里，只有用例在读。`grantAudience` 提成常量 `PWSH_AUDIENCE`，不可用时的契约现在也带它。
- **用例**：`probe-failure.test.ts` 改名 `probe.test.ts`，原来三条都保留，新增七条。保留的三条跟着行为改了两处：前两条去掉了对服务上 `unavailableReason` 的断言（字段没有了），权限拒绝的提示照旧断言，没安装那条多断言了执行失败的提示；第三条原来断言挂载失败、工具没有登记，现在断言挂载成功、调用以这个错误失败、1 分钟后重新探测，标题也跟着改了。`lifecycle.test.ts` 三处跟着新的 `registerTools` 参数改，断言没有放宽；没有进程权限那条原来读服务上的 `unavailableReason`，改成读权限拒绝的原因。`pwsh.windows.test.ts` 的挂载用例多走一次取资源和审批判断，只在 Windows 上跑。
- **守卫和文档**：`scripts/perf-guards.json` 加 `pwsh-probe-off-mount`，登记两条用例。`perf-backlog.md` 已完成表加一行。包的 README、`agent-windows-shell.md`、技术债表「Windows 桌面体验」、学习文档第 4 条、发布记录跟着改。

### 🧠 Design Intent (Why)

主 Agent 的挂载在 Host 报就绪之前，探测多久，就绪就晚多久。探测是把 PowerShell 真的启动一次：开机后第一次启动 Windows PowerShell 5.1 量到过 1.6～10.2 秒，解释器卡死时每个候选要等满 20 秒（`docs/histories/2026-12/20261220-1130-pwsh-probe-timeout.md`）。而探测结果要到 Agent 第一次执行命令、审批之前才用得上。

- **为什么挂载时就在后台开始，不等到第一次调用**：等到第一次调用才开始，这几秒就落在用户的第一条命令上。挂载时开始，到第一条命令时通常已经探测完。
- **为什么分 `check` 和 `known`**：运行时对一次调用先取资源、再做判断，两步之间不会插进别的代码，但取资源本身可以等很久。只有一个「过了 1 分钟就重新探测」的入口时，一次调用的两步可能被两次探测回答：资源是按「不可用」取的空列表，判断却是按新选中的解释器做的，结果是一条莫名其妙的「工作目录不在工作区内」。所以只有取资源（`check`）会开始新的探测，判断和执行（`known`）只读最近一次结束的探测。
- **为什么选中之后不再探测**：审批绑定了解释器。解释器文件被换掉由执行前的核验（`unchanged`）发现，不靠重新探测。
- **为什么 1 分钟从探测结束算起**：从开始算的话，一次超过 1 分钟的探测还没结束，旁边就会再起一次。
- **为什么是 1 分钟，重试时为什么让调用等**：和沙箱后端探测失败后的冷却一样（`packages/sandbox/sandbox/src/select.ts`）。第一次失败多半是冷启动超时，PowerShell 启动过一次之后再探测不到 1 秒，让这次调用等一下就能用上。代价在 PowerShell 一直卡死的机器上：原来是挂载慢一次、之后的调用立刻被拒绝，现在每过 1 分钟有一次调用要等满探测时限才被拒绝。
- **为什么卸载后按不可用拒绝**：卸载之后才创建的执行器没有人关。而且这次调用接下来会向用户请求审批，批了之后命令也跑不了。
- **为什么意料之外的错误不当成不可用**：当成不可用会把探测代码自己的 bug 藏成「没装 PowerShell」。原来它让挂载失败，现在挂载不等探测，能报出来的地方只剩调用。
- **为什么探测没有做成可以取消**：启动子进程用的 `runBounded`（`@actspace/sandbox` 的 node 端口）没有取消信号，加上要改沙箱包的接口，超出这次的范围。后果登记在技术债表。
- **为什么进程控制在挂载时就交**：Host 拿这个控制在强制退出时杀命令。等选中解释器再交，就要处理「交之前 Host 已经在退出」和「重试后再交一次」，挂载时交一个会自己去找执行器的控制没有这些情况。

### Unverified & Leftovers（未验证与遗留）

- **验证**：
  - `packages/shell/tool-pwsh` 的用例在本地 Linux 上 32 条通过、14 条跳过（跳过的只在 Windows 上跑）。`probe.test.ts` 的 10 条在旧的 `plugin.ts` 上跑，8 条失败；通过的两条（没安装时给安装建议、没有进程权限时不探测）测的是没有变的行为。
  - 对 `plugin.ts` 做了 20 种变异，19 种有用例失败：挂载等探测、挂载时不开始探测、不再重试、选中后还重试、判断时开始新探测、冷却从探测开始算、冷却改成 10 分钟、意料之外的错误不重试、意料之外的错误下一次调用就重试、意料之外的错误报成不可用、探测失败给安装建议、没有进程权限也探测、卸载后还创建执行器、卸载没被记下、卸载后给安装建议、卸载等探测、进程控制在挂载时就绑定执行器、不交进程控制、契约不带 `grantAudience`。没被发现的一种是「执行时开始新探测」：经过运行时的调用走到执行时解释器已经选中，两种写法没有区别。
  - 在 4 核 Linux 上量过挂载还拦不拦就绪：把 `discoverPowerShell` 在非 Windows 上临时改成等 5 秒再返回，重新构建后用 `scripts/check-startup-budget.mjs` 的 `measureHost` 各启动 7 次。旧的 `plugin.ts` 启动到就绪中位数 5,927 毫秒（5,916～5,956），新的 1,004 毫秒（987～1,036）；不加这 5 秒时新的是 1,015 毫秒（976～1,044）。临时改动量完已还原。
  - `pnpm test:changed --base origin/main`、`pnpm run ci`、`pnpm lint`、`pnpm check:perf-guards`、`pnpm check:packages`、`pnpm check:docs` 等通过，见 PR 说明。
- **未验证**：
  - 本地没有 Windows。真的启动 PowerShell 的路径只有 PR 上 Windows 的任务在跑：`pwsh.windows.test.ts` 的挂载用例，和 `scripts/test/platform.test.mjs` 里挂载打包后的插件、走审批再执行的两条。
  - 没有在 Windows 上对比量过改动前后的就绪时间。上面 Linux 的数用的是定时器，不占 CPU 和磁盘，只说明就绪不再等探测。真的探测时它和 Host 启动同时跑，会让就绪慢多少没有量。
- **遗留**（都登记在技术债表「Windows 桌面体验」）：
  - 探测不能中途取消。Host 进程要等探测的 PowerShell 子进程结束才能退出，每个候选最多 20 秒，桌面端等 15 秒后强杀 Host。调用在等探测时被取消，要到探测结束才返回。卸载时有调用在等探测的，卸载要等这个调用返回，最多 30 秒。
  - 在只有 Windows PowerShell 5.1 的真机上量一次改动前后的就绪时间。

### 📚 学习沉淀

- `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md` 第 4 条补上 `pwsh` 的探测现在也会重试。没有新建文档：`check` 和 `known` 的规则写在 `interpreterProbe` 的注释里，读代码看得到。

### 📁 Files Modified

- `packages/shell/tool-pwsh/src/plugin.ts`
- `packages/shell/tool-pwsh/src/permission.ts`
- `packages/shell/tool-pwsh/src/interpreter.ts`（注释）
- `packages/shell/tool-pwsh/src/test/probe.test.ts`（由 `probe-failure.test.ts` 改名）
- `packages/shell/tool-pwsh/src/test/lifecycle.test.ts`
- `packages/shell/tool-pwsh/src/test/pwsh.windows.test.ts`
- `packages/shell/tool-pwsh/README.md`
- `docs/design-docs/tool-system/agent-windows-shell.md`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-12/startup-limits-need-first-launch-numbers.md`
- `docs/releases/feature-release-notes.md`
