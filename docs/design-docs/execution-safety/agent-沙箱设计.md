# 沙箱设计

> 工具沙箱（含地基）、工具沙箱的出沙箱与回退（第 9 节）已实现。评估沙箱曾经实现，现已删除，评估改用 Harbor（见第 6 节）。Windows x64 的两种后端和限制见第 5.3 节。

## 1. 结论

沙箱是 Harness 里的一个概念，由一组**可替换的 Harness 插件**实现：一个管理器插件，加上若干后端插件。换后端、换成自己写的沙箱、甚至完全不要沙箱，都只是改 Harness 组合。

- macOS / Linux：nono 后端。nono 命令行程序随应用打包，只用我们自己打包的那份，系统里装了也不用。
- Windows x64 优先探测 Microsoft ProcessContainer，能力不足时再评估仅支持 PowerShell 的 AppContainer。
- **不能悄悄改为不加沙箱执行**：组合里没有沙箱，或者沙箱不可用时，Bash 和 PowerShell 按“沙箱外执行”走审批。`full-access` 模式下命令按设计不进沙箱；其他模式下 Agent 只能带理由申请出沙箱，每次都要批准（第 9 节）。

**第一期打地基，后两期只做扩展。** 契约、策略合并、能力模型、执行生命周期、结果状态在第一期一次做完整；功能可以少，例如网络只实现“不限制 / 断网”，但第二、三期不应该需要改契约。

沙箱服务两种场景，对应两种沙箱：

| 名称 | 服务对象 | 何时启动 | 执行单位 |
|---|---|---|---|
| **工具沙箱** | `bash` 和 `pwsh` 工具 | 每次工具调用 | 一条命令及其后代进程 |
| ~~评估沙箱~~（已删除） | 曾用于 Harness 自进化的候选版本评估 | — | — |

## 2. 分期

| 期 | 范围 | 平台 | 后端 |
|---|---|---|---|
| 第一期 | 全部地基 + 工具沙箱 | macOS、Linux | nono（`wrap`）、Seatbelt |
| 第二期（已实现后删除） | 评估沙箱（沙箱能力 + 最小使用方）；评估改用 Harbor 后，`evaluation` 用途与 `harness-evaluation` 已删除，nono 的 `run` 与域名代理能力保留 | macOS、Linux | nono（`run`，域名代理） |
| 第三期 | Windows 的工具沙箱 | Windows 10 / 11 x64 | Microsoft ProcessContainer 和 AppContainer |

Windows 后端的可用性由实际执行命令的 Host 探测。

## 3. 插件结构

```mermaid
flowchart TD
    HOST["Host 进程端口<br/>起进程 · 终止进程 · 随包程序路径"]
    M["sandbox 插件（管理器）<br/>后端注册 · 策略合并 · 按能力选后端 · 执行生命周期"]
    N["sandbox-nono 插件"] -->|register| M
    S["sandbox-seatbelt 插件"] -->|register| M
    W["sandbox-windows 插件"] -->|register| M
    A["sandbox-appcontainer 插件"] -->|register| M
    HOST --> M
    HOST --> N
    HOST --> S
    HOST --> W
    HOST --> A
    BASH["shell-tools / pwsh-tools<br/>可选依赖 sandbox"] -->|run| M
```

| 插件 | 提供 | 依赖 |
|---|---|---|
| `sandbox`（管理器） | `sandbox` 服务：注册后端、查询状态、执行 | Host 进程端口 |
| `sandbox-nono` | 向管理器注册 nono 后端 | `sandbox`、Host 进程端口（含 nono 路径） |
| `sandbox-seatbelt` | 向管理器注册 Seatbelt 后端 | `sandbox`、Host 进程端口 |
| `sandbox-windows` | 注册 Microsoft ProcessContainer 后端 | `sandbox`、Host 进程端口（含 MXC 路径） |
| `sandbox-appcontainer` | 注册离线 PowerShell 后端 | `sandbox`、Host 进程端口（含随包程序路径） |

- **Host 只提供资源，不决定用不用沙箱。** Host 进程端口提供最基础的能力：起进程、按进程组发信号、告诉插件随包程序在哪里。仓库约定只有 Host 侧代码直接起子进程，Harness 插件通过端口获得能力，沙箱插件也遵守这一点。
- **后端可以热插拔。** 后端插件启动时调用 `sandbox.register(backend)`，插件释放时自动注销。
- **shell-tools 和 pwsh-tools 把 `sandbox` 作为可选依赖。** 拿到了就交给沙箱执行；拿不到（组合里去掉了沙箱）就按“沙箱外执行”走审批。
- **为什么不怕自进化换掉沙箱：** 去掉沙箱会变成审批，不会悄悄执行；换成别的沙箱属于自进化本身的审批范围（`evolution-approval.ts`）。

## 4. 管理器契约

### 4.1 执行请求描述需求

| 字段 | 含义 | 第一期 | 第二期 |
|---|---|---|---|
| `purpose` | 只有 `tool`（曾有 `evaluation`，已删除） | 模板只实现 `tool` | 曾实现 `evaluation` 模板，已删除 |
| `tool` | 调用工具名 `bash` 或 `pwsh`，用于按后端支持的工具筛选 | — | — |
| `argv`、`cwd`、`env` | 程序与参数（数组）、工作目录、环境变量 | 实现 | — |
| `filesystem` | 读写、只读、禁止读取、禁止写入的路径 | 实现 | — |
| `network` | `unrestricted` / `blocked` / `allowlist`（域名列表，可带本机端口 `localPorts` 与上游代理 `upstreamProxy`） | 实现前两种 | 实现 `allowlist`、本机端口与上游代理（nono `run`） |
| `network.credentials` | 由沙箱外代理注入的凭据（候选只拿到替身 token） | — | 契约预留，后端报告 `unsupported` |
| `limits` | 内存、CPU 时间上限 | — | 契约预留，后端报告 `unsupported` |
| `timeoutMs` | 整次执行的最长时间 | 实现 | — |
| `requiredCapabilities` | 缺了就不能执行的能力 | 实现 | — |

第二期只做加法：新字段都是可选的，没有用到它们的第一期调用不受影响。

### 4.2 策略合并

启动前按“默认策略 → 用途模板 → 本次调用”合成一份**固定策略**，之后不再变化。本次调用只能收窄，不能放宽模板没有给的权限。

插件改动由 Host 按会话登记。Bash 把本会话的仓库和 worktree 真实路径放进 `pluginEdits`。沙箱只增加对应 worktree 和 `repo/.git` 的写权限。`repo/` 下的检出文件保持只读。临时目录覆盖插件仓库时，不再放开整个临时目录。沙箱内运行时，工作区与插件仓库或 worktree 目录重叠、登记路径被重定向，拒绝执行；已批准在沙箱外运行（完全访问或出沙箱）的命令没有这层隔离，不查重叠。

公共 `.git/hooks` 和 `.git/config` 必须禁止写入。后端缺少 `filesystem.write-deny` 时，带插件改动权限的沙箱请求准备失败，不降级为事后恢复。评估时授权不变，改动结束时撤销并停止带该授权的命令。

### 4.3 能力分三档

每个后端对每项能力报告 `full` / `partial` / `unsupported`：

| 能力 | 含义 |
|---|---|
| `filesystem.write` | 限制写入范围 |
| `filesystem.read-deny` | 禁止读取指定路径 |
| `filesystem.write-deny` | 在可写目录中禁止写入指定路径（如工作区的 `.git/hooks`、`.git/config`） |
| `network.blocked` | 完全断网 |
| `network.allowlist` | 只放行指定域名 |
| `process.inherit` | 后代进程继承限制 |
| `network.local-ports` | 白名单之外放行本机（`127.0.0.1`）的指定端口（第二期） |
| `network.upstream-proxy` | 放行的流量再转给上游代理（第二期） |
| `network.credential-injection` | 沙箱外注入凭据（契约预留） |
| `process.resource-limits` | 内存、CPU 时间上限（契约预留） |

工具审批查询 `sandbox.status("tool", tool)`，执行请求传入相同工具名。选择器跳过 `tools` 声明不支持该工具的后端。只有覆盖全部必需能力（`full`）的后端才会被选中，选择顺序按注册优先级（macOS 上 nono 先于 Seatbelt，Windows 上 ProcessContainer 先于 AppContainer）。没有合格的后端就返回“不可用”和每个后端不合格的原因。

### 4.4 执行句柄

`run(request)` 返回执行句柄，管理器负责完整生命周期：

- 准备：合并策略 → 选后端 → 后端生成启动方式。准备失败时，目标命令**一次也不执行**。
- 运行：输出流、等待结果、`terminate()`。
- 终止：先向整个进程组发送 SIGTERM，到期仍未退出就发送 SIGKILL，等待有限时间后报告是否有残留。超时与取消走同一条路径。
- 清理：调用后端的清理逻辑，例如删除临时策略文件。

### 4.5 结果状态

执行结果有四种：`prepare_failed`（附原因，命令未执行）/ `exited`（退出码或信号）/ `timed_out` / `cancelled`（后两种附带是否有进程残留）。另外附一份沙箱事实：隔离方式（`sandboxed` / `inherited` / `none`）、选中的后端与版本、各能力档位、策略指纹、清理是否成功。“程序怎么结束”与“沙箱是否正常准备和清理”是两件事，分开记录：清理失败不改变执行结果，只记在事实里。

### 4.6 继承外层沙箱

管理器支持“继承”模式：已经运行在外层沙箱里（例如 Harbor 的容器）时，不再启动新沙箱，命令直接执行，结果标明 `inherited`。这个模式**只能由 Host 的显式启动参数打开**：CLI 的 `--sandbox-inherited` 写进 Host 沙箱端口（`inherited: true`），管理器从端口读取。

- 不读取环境变量：否则用户环境里设了同名变量就能关掉沙箱。
- 不放在管理器插件配置里（第一期的做法，第二期移除）：插件配置属于 Harness 组合，自进化产生的候选组合可以带上它，在普通 App 里悄悄关掉工具沙箱；而且启动候选时改写它的配置，评估的版本就和最终 apply 的版本不一致了。“是否已在外层沙箱里”是 Host 知道的事实，由 Host 告知。

## 5. 后端

### 5.1 nono（macOS、Linux）

- 工具沙箱用 `nono wrap`：nono 施加限制后直接变成目标命令，不留常驻进程。用户在 Mac 上实测，比直接用 Seatbelt 每次多 4–5ms。我们拿到的进程号就是目标命令本身，终止进程组即可覆盖后代进程。
- 曾经的评估沙箱用 `nono run`，现在保留这套能力：supervisor 在 Mac 上让短命令多出约 200ms、多占约 17MB，但能提供域名代理、凭证注入、审计和回滚。请求的网络为 `allowlist` 时后端改用 `run -s --no-diagnostics --no-audit --no-rollback -p <profile>`（不加后两个参数，nono 会往 `~/.nono` 写审计与回滚数据），两个平台都用 profile 模式：Linux 权限清单会静默忽略上游代理，`-c` 又不能和命令行参数一起用。域名写进 `allow_domain`，本机端口写进 `open_port`，上游代理写进 `upstream_proxy`。nono 会给子进程设置 `HTTPS_PROXY` 与 `NODE_USE_ENV_PROXY`；Node 22.22（系统 Node 与 Electron 39 自带的 Node）的 `fetch` 实测会走这个代理。调用方环境里的代理变量在白名单下会被去掉，否则会绕过 nono 的代理。
- 本机服务要单独放行端口：nono 设置的 `NO_PROXY` 让本机地址直连、不经过代理，把 `127.0.0.1` 写进域名白名单不起作用。
- `allow_domain` 为空时 nono 不启动代理、网络完全放开。所以只有本机端口、没有域名的白名单写成 `block: true` 加 `open_port`。
- nono profile 默认带系统写入组：macOS 的 `system_write_macos` 放行 `/tmp`、`/private/tmp`、整个 `/private/var/folders`（所有临时目录）与 `$TMPDIR`，Linux 的 `system_write_linux` 放行 `/tmp`。曾经的评估沙箱用 `groups.exclude` 排除它们，现已删除，所有沙箱都保留这两个组。
- 策略用配置文件一次性给出，不拼命令行参数：Linux 用权限清单（`-c`），macOS 用 profile（`-p`）。原因是 nono 权限清单的 `deny` 不生效，只有 macOS profile 的 Seatbelt 规则能在可写的工作区里禁止写入 `.git/hooks`、`.git/config`。
- 拒读名单里，除了 `~/.ssh` 这类凭据目录，还有 ActSpace 自己的密钥文件 `<dataRoot>/secrets.json`。路径（`secretsPath`）由 Host 的沙箱端口按 `dataRoot` 算出，策略模板（`sandboxTemplate`）把它并进 `denyRead`，拒读，`dataRoot` 是自定义目录时拒读的是那个目录下的文件；解析策略时再取真实路径。桌面端、命令行和 Host 创建沙箱端口时都传入 `dataRoot`，有测试固定不会漏传。沙箱里的命令读不到它；沙箱关闭时文件权限（0600）挡不住 Agent 自己运行的命令，这是已知限制。可写目录包含这个文件时，沙箱按“可写目录与拒读路径重叠”的规则拒绝创建，所以工作区不能是主目录或它的上级。位置见[目录布局设计](../core-directory-layout.md)第 8 节。
- “全部可读，减去凭据目录”用拆分覆盖表达：从 `/` 开始，不含排除路径的目录整体授权，含排除路径的展开子项。nono 不允许授权它自己状态目录的上级（`/`、`$HOME`），拆分覆盖同时绕开这个限制。单独授权的符号链接若指向排除路径之内或之上就跳过，因为 nono 按链接目标授权。
- macOS 上拆分只绕开 nono 状态目录，禁止读取写成 `(deny file-read* …)` 规则：把禁止读取的路径也拆开会让授权条目从约 110 条涨到约 1100 条，nono 每次启动从约 40ms 涨到约 900ms。Linux 只能靠不授权来禁止读取。
- Linux（Landlock）无法在可写目录里挖出只读子目录，`filesystem.write-deny` 报告 `unsupported`，第一期 Linux 上 nono 不合格，bash 走审批。评估沙箱（已删除）当时只写副本与临时目录，不需要这项能力。
- 启动 nono 时去掉所有 `NONO_*` 环境变量，它们会改变 nono 的授权。
- 分发：打包 `aarch64/x86_64-apple-darwin` 与 `aarch64/x86_64-unknown-linux-gnu` 四个版本，锁定版本号、校验 SHA256，macOS 上随应用签名。nono 采用 Apache-2.0 许可证。
- 只按明确的路径查找 nono：打包版只认随包的 `resources/app/sandbox-components/bin/nono`；开发版依次是 `ACTSPACE_NONO_PATH`、仓库 `dist/sandbox-components/<platform>-<arch>/nono`（`pnpm sandbox:fetch-nono` 获取）。不在 PATH 里查找，系统里装的也不用：版本无法保证一致，也无法确认是否被替换过。
- 不使用 Node SDK `nono-ts`：它只能对当前进程施加限制，而且撤不回来；它也将于 2026-11-01 归档。

### 5.2 Seatbelt（macOS）

原 shell-tools 里 `sandboxSpawn` 的 SBPL 规则已搬入 `sandbox-seatbelt`（shell-tools 不再自己起 `sandbox-exec`），注册优先级低于 nono。`sandbox-exec` 已被 Apple 标为弃用，以后可以去掉这个插件。

### 5.3 Windows x64

Windows 10 和 11 使用相同的后端选择逻辑。按本机探测结果与请求所需能力选择，系统版本号不能代替实际能力探测。两个插件只在 Windows 上注册。

| 后端 | 优先级 | 命令与文件访问 | 网络 |
| --- | --- | --- | --- |
| [`windows`](../../../packages/sandbox/sandbox-windows/README.md) | 100 | Microsoft MXC 的 `wxc-exec.exe` 探测 ProcessContainer 和路径拒绝能力。可运行 PowerShell 和 Git Bash，按策略指定可写目录。写入禁令会收紧为读写禁令。 | 支持不限制或断网 |
| [`appcontainer`](../../../packages/sandbox/sandbox-appcontainer/README.md) | 50 | 仅支持 `pwsh`，包括 PowerShell 7 和 Windows PowerShell 5.1。工作区和会话临时目录使用独立副本。 | 命令与子进程均离线，即使请求允许联网 |

MXC 不满足条件时，管理器才评估 AppContainer。两者均不支持域名白名单、指定端口例外和进程资源限额。已选后端在启动准备阶段拒绝命令时，返回准备失败，不自动换后端、不自动在沙箱外执行。仅有 AppContainer 可用的主机不能据此隔离 Git Bash。

AppContainer 副本保留工作区内的相对路径，跳过所有 `.git` 和禁止读写的路径。快照跳过源硬链接和常见依赖、构建目录，拒绝其他位置的符号链接、目录联接、特殊文件和超出规模限制的内容，拒绝回写链接。若应用依赖原文件的绝对路径、Git 配置或联网，应先确认命令是否适用。管理器仅在进程正常退出、退出码为 0 且没有守护恢复失败时调用 `PreparedLaunch.commit()`，回写新增或修改的普通文件。失败或取消也会调用 `dispose()` 清理副本和临时配置。回写或清理失败记录在 `facts.cleanup`。删除和重命名跳过且保留原路径，其他文件照常预检，冲突会阻止回写。`facts.writeback` 在提交成功时记录跳过的原路径和改名目标，在命令失败、超时或取消而未提交时标记副本改动已丢弃。直接写入的后端不产生这个字段。工作区已有目录和文件的访问控制列表保持不变。

各后端的能力探测、合成目录测试和真实命令隔离分别验证。探测到 MXC 不可用只能说明拒绝分支生效。Windows 上还需分别检验两种 PowerShell 的父子进程、限制路径、网络约束、取消、超时和清理。详见[Windows 命令执行与 PowerShell 插件](../tool-system/agent-windows-shell.md)。

## 6. 评估沙箱（已删除）

评估沙箱已删除，评估改用 Harbor，见 [V2-02](../自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md)。

第二期曾经做过：`harness-evaluation` 用 `sandbox` 服务以 `purpose: evaluation` 启动候选 Harness 的子进程，由 nono `run` 做域名白名单，候选只写本次评估的临时目录。它随 Harbor 方案一起删除：`harness-evaluation` 包、Host 评估端口、`evaluation` 用途和对应的 nono 配置都不再存在。保留下来的有：沙箱的 `allowlist` 网络、本机端口、上游代理，以及继承模式（4.6，`--sandbox-inherited`），后者在 Harbor 的容器里还要用。

## 7. 排除的方案

- **沙箱放在 Host 里、不可替换**：用户决定沙箱是 Harness 概念，可以替换、可以不要；安全性由“去掉沙箱就转审批”和自进化审批来保证。
- **第一期只做“准备启动”**：执行生命周期第一期就由管理器负责。
- **Windows 上用 nono**：nono 没有原生 Windows 后端，上游方案 NEP-0005 还是草案。通过 WSL2 使用要求用户安装 WSL2，而且 bash 会在 Linux 环境里执行，用不上用户的 Windows 工具链。
- **`nono-ts`**、**在 PATH 中查找 nono**：原因见 5.1。
- **沙箱不可用时悄悄执行**：调用方会误以为命令是受限的。
- **用环境变量判断嵌套**、**用管理器插件配置打开继承模式**：原因见 4.6。
- **让 Agent 每次自己选进不进沙箱**、**沙箱内失败后自动弹窗重试**、**出沙箱的批准记住（会话内同一条命令、前缀规则）**：原因见第 9 节。

## 8. 实测结论（nono 0.80.0）

- nono 权限清单的 `deny` 不生效；禁止读取改用拆分覆盖，禁止写入只有 macOS profile 能表达（见 5.1）。
- macOS 上 nono 会拦截钥匙串，沙箱内 `git push`、`gh` 需要申请沙箱外执行；用户接受这个更严格的行为。
- 每次 `wrap` 的额外耗时：权限清单模式约 31ms，profile 模式约 55ms（授权条目约 110 条）。
- Linux 需要 Landlock（内核 5.13+）；不支持时 nono 后端报告不可用。
- Cordis 准入原本不支持可选依赖，第一期补上：组合条目的 `optionalInjects` 必须与 `optional: true` 的契约一致。

第一期实施后补充：

- shell-tools 的权限判断按 `sandbox.status("tool")` 决定进程资源的 `noSandbox`；执行端只认批准时的 `noSandbox`，不在执行时重新判断。批准时有沙箱、执行时沙箱不可用，结果是 `SANDBOX_PREPARE_FAILED`，命令不执行。
- 经真实 Host 端到端（`touch`）：nono 约 60ms，Seatbelt 约 14ms；工作区内写入、`git status`、`pnpm --version` 成功，`~` 下写入、读取 `~/.ssh` 失败，后台任务停止后无残留进程。
- Linux 在 Docker Desktop（arm64，内核 6.12，Landlock V6）中实测：nono 拦截工作区外写入、凭据读取与网络；`tool` 沙箱因 `filesystem.write-deny` 不支持而不可用，bash 转审批。

第二期实施后补充：

- `run` 的额外耗时（`/usr/bin/true`，5 次中位数）：macOS 上 `run` 158ms、`wrap` 45ms；Linux 上 `run` 41ms、`wrap` 7ms。多出来的是代理启动，一次评估只启动一次。
- supervisor 是进程组长，对进程组终止后没有残留；只终止组长会留下子进程。退出码原样透传。
- 白名单、本机端口、上游代理在 macOS 与 Linux（Docker，Landlock V6）上都生效：不放行的域名 CONNECT 403，去掉代理变量直连也被拦。
- 集成测试（真实 nono + 真实 CLI + 本机假模型服务）发现了 5.1 里的两处 nono 默认行为：系统写入组让候选能写原工作区所在的临时目录；空的 `allow_domain` 让网络完全放开。两处都已修正，并有用例覆盖。
- Linux 上候选能正常跑通，但 Docker Desktop 的 virtiofs 挂载目录与 Landlock 不兼容：`nono why` 说允许、读取却报 EACCES。在 Docker 里测要把仓库复制进容器自己的文件系统，并用 `docker run --init` 回收僵尸进程。

出沙箱与回退实施时补充（macOS，nono 与 Seatbelt）：

- 沙箱拦截写入一律报 `Operation not permitted`（EPERM），命令自己的权限错误是 `Permission denied`（EACCES），可以区分；被拦命令的退出码有 1、4、255，所以识别时只排除 2、126、127。
- npm 被拦时 `EPERM` 出现在较前面，最后几行是误导性的 “sudo chown” 建议，所以要看输出末尾 8KB，不能只看最后几行。
- 钥匙串没有稳定特征：`gh` 在两个后端都只报 “token 无效”；nono 下 `security`、`git credential-osxkeychain` 报 `-50` 参数错误，Seatbelt 下与沙箱外相同。所以钥匙串不做匹配，只在工具描述与参数描述里点名 `git push`（HTTPS）和 `gh`。

## 9. 工具沙箱的出沙箱与回退

调研了 Codex（CLI 与 App 共用 `codex-rs`）、Cursor、DSH、OpenCode 的做法后确认。

**Bash 和 PowerShell 默认优先使用可用沙箱。** 主动申请在沙箱外运行时，需要提供理由并接受本次调用的审批。下图描述 Bash 的提示逻辑。PowerShell 有独立权限域，首版不提供前缀授权，沙箱内和沙箱外的审批都不可复用。

```mermaid
flowchart LR
    A["bash 调用"] --> M{"权限模式"}
    M -->|full-access| R["沙箱外执行<br/>（继承模式下标 inherited）"]
    M -->|"default / auto-review"| P{"带 sandbox_permissions?"}
    P -->|否| S["沙箱内执行"]
    P -->|"require_escalated + justification"| AP["审批：真实环境<br/>卡片显示理由"] -->|批准一次| R
    S --> D{"像是被沙箱拦了?"}
    D -->|是| H["结果末尾加提示：<br/>可以带参数重试一次"]
    D -->|否| OK["正常返回"]
```

- **何时进沙箱**：`default` 与 `auto-review` 模式下每条 bash 都进沙箱。`full-access` 不进：这个模式本来就自动批准出沙箱的申请，进沙箱只会多失败一次，Codex、DSH、Cursor 在完全放开时也都不用沙箱。沙箱不可用时（未加载沙箱或没有后端满足策略）照旧按“沙箱外执行”走审批。决定在批准时作出、记在进程资源的 `noSandbox` 上，执行端只认它：切换模式从下一条命令起生效，已在后台跑的任务保持启动时的状态。
- **出沙箱的参数**：`sandbox_permissions: "require_escalated"`，必须同时给 `justification`（一句话，显示在审批卡上）；只给其中一个就拒绝，不弹审批。取值只有一个，因为工具沙箱只有“进”和“不进”两档；DSH 有多档模式，所以它的取值是模式名。`full-access` 下或沙箱不可用时带了也照常执行。原来的 `requiredPermissions: ["no_sandbox"]` 删除，不保留兼容。
- **告诉模型的话**：注册 Bash 时按执行端平台和 `sandbox.status("tool", "bash")` 说明权限。macOS 和 Linux 的工具沙箱默认开放网络，保护插件主检出、Git hooks 和配置，凭据目录不可读。macOS 的 nono 拦截钥匙串，备用 Seatbelt 禁读钥匙串文件，不能据此断言所有钥匙串服务都被拦截。`git push`（HTTPS）和 `gh` 可能认证失败。Linux 禁读 `~/.local/share/keyrings`，普通工具请求通过退出时恢复保护 Git 文件，无需 Landlock 支持目录内禁止写入。无可用后端时，默认模式须经一次性审批才在沙箱外执行。沙箱外和 `full-access` 沿用宿主网络和凭据权限，继承模式仍受外层沙箱限制。只有命令被拦或明确需要额外权限才申请沙箱外执行。
- **识别“被沙箱拦了”**：命令在沙箱里运行（结果为 `sandboxed`）、退出码不为 0 也不是 2、126、127（命令自己的用法错误与“找不到命令”），并且输出里有该后端的拦截特征串。特征串按 nono、Seatbelt 实测确定（写工作区外、写 `.git/hooks`、钥匙串、写工作区外的包缓存）。这是猜测，普通命令自己报 `permission denied` 也会带上提示；Codex 与 DSH 都接受这个代价。只在命中时提示，不是每次失败都提示，避免模型一上来就申请。
- **提示怎么给**：命中时在工具结果末尾加一行，说明可能被沙箱拦了、可以带 `sandbox_permissions` 与 `justification` 重试一次并会请求批准、不该需要这些权限就换做法。后台任务结束的通知同样处理。沙箱没准备好、命令根本没跑（`SANDBOX_PREPARE_FAILED`）的提示不变。
- **回退由模型驱动**：不自动弹“失败了，要不要沙箱外重跑”。Codex 只在最严的审批模式下这么做，默认也交给模型；模型知道这条命令是否真的需要那些权限，自动弹窗会把每次误判都变成一次打扰。
- **批准只对这一次有效**：出沙箱的批准不记住，也没有前缀授权（前缀授权只用于符合条件的沙箱内 Bash 命令）。用一段时间、看实际申请频率再决定要不要做会话内记住或前缀规则（Codex、Cursor 的做法）。
- **auto-review 模式**：出沙箱的申请照常交给自动审查，审查看到的调用参数里包含 `justification`。
- **继承模式的标记**：已经运行在外层沙箱里（例如 Harbor 的容器）时，bash 不再自己进沙箱，但外层沙箱仍在，结果标 `inherited` 而不是 `none`：管理器在继承模式下优先报告 `inherited`。
- **系统写入组不变**：工具沙箱保留 nono 默认的系统写入组（`/tmp`、macOS 的 `/private/var/folders`），与 Cursor、Codex 默认放行临时目录一致；用户的 `$TMPDIR` 本来就由 shell-tools 显式放行。以后要收紧再加设置项。
