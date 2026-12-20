## [2026-12-20 23:00] | Task: 安装包里的评估命令行包两份并成一份

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 都按照你的推荐来吧。

推荐的后续里有这一项：评估用的 Linux 命令行包，每个平台的安装包里都放了内容相同的两份，并成一份。它来自安装包瘦身那一轮登记的技术债。

### 🛠 Changes Overview

**Scope:** `@actspace/harness-evaluation`（评估插件和它的 Python 适配器）、`scripts/package-evaluation-resources.mjs` 和它的测试、`scripts/release-package.sh`（只改一行注释）、文档。

**Key Actions:**

- **安装包里只放一份**（`scripts/package-evaluation-resources.mjs`）：原来把 `linux-arm64/`、`linux-x64/` 两个目录的包各拷一份进安装包，现在只拷一份，放在 `evaluation/agent-cli-managed/actspace-agent.tar.gz`。
  - 两个目录的包都要在，而且内容相同（比 sha256），才拷。不相同就报错并提示重新运行 `pnpm package:agent-cli --linux-portable`。这样放进安装包的一定是两种架构都能用的那种包，不会是给某一种架构单独打的。
  - 打包的来源没有变：`artifacts/agent-cli-managed/linux-{arm64,x64}/`、发布工作流里 `evaluation-linux-cli` 这个产物、`release-package.sh` 里「缺任一份就重打」的检查都和原来一样。
- **每种架构用哪个包，由评估插件决定**（`src/resources.ts` 新增 `evaluationArchives`）：先找目录下直接放着的那一份（发布版），没有再找 `linux-<架构>/`（开发版）。结果是「架构 → 包的路径」，写进任务配置里适配器的 `archives` 参数，主评估、单题重试和会话回放都带上。
  - 云端评估开始前的检查（`ensureCloudArchive`）用同一个找法，所以发布版只有一份时不会再去调打包脚本。
- **适配器只按架构取**（`actspace_agent.py`）：构造参数 `archive_root` 换成 `archives`。在容器里查到架构之后从里面取路径，没有这个架构的包就报「缺少 Linux <架构> 的命令行包」。取包放在安装依赖之前，缺包时不再先花时间装 `curl`、下载 Node。
- **测试**：
  - `scripts/test/package-evaluation-resources.test.mjs`（新建，4 条）：安装包里只有一份包和适配器；两份内容不同时报错、不往安装包里放；缺 x64、缺 arm64 各报各的。
  - `src/test/environment.test.ts` 加 1 条：开发版按架构分目录找；发布版只有一份时两种架构都用它；空文件不算；共用的那一份和分目录同时存在时用共用的。
  - `src/test/adapter.test.ts` 加 1 条：按容器架构上传评估插件给的包；没有这个架构的包时先报错，不装依赖。
  - `src/test/service.test.ts` 加 1 条、改 2 条：发布版只有一份时云端照常评估，任务配置里两种架构都指向这一份；主评估和回放的任务配置里都有 `archives`。这几条会用真的适配器按任务配置里的参数构造一次，评估插件和适配器的参数对不上就失败。
- **文档**：评估插件 README（开发版和发布版各从哪里取包、谁决定用哪个、为什么共用的那一份优先）、`docs/CICD.md`（本地打包时两份内容要相同，安装包里只放一份）、评估设计文档（适配器一节和资源表各补一句）、发布记录、技术债（体积那一行去掉已经做完的这一处，并更新体积；新登记一条，见遗留）。

### 🧠 Design Intent (Why)

- **为什么可以只放一份**：`pnpm package:agent-cli --linux-portable` 打出来的包里没有本机二进制（打包时会先拒绝含本机二进制的依赖），它给两种架构写的本来就是同一个文件。Node 由适配器在容器里按架构另外下载。每份约 38 MB，本身已经压缩过，外层再压不动，所以下载包和磁盘上都多占一份。
- **为什么判断放在评估插件里，不放在适配器里**：评估设计文档 5.3 的约定是适配器里没有判断逻辑，所有逻辑在 TS 的评估插件里。适配器只拿「架构 → 路径」按架构取。
- **为什么共用的那一份优先**：Windows 和 Linux 的发布包是压缩包，解压后直接运行。把新版本解压到旧版本的目录上时，旧版本留下的 `linux-arm64/`、`linux-x64/` 还在原处，里面是旧版本的命令行包。分目录优先的话，会拿旧包去评估新的 Harness。
- **为什么来源目录不动**：来源按架构分目录这件事，打包脚本、发布工作流和开发版都在用。只改安装包里的布局，改动面最小，开发版的行为完全不变。
- **为什么两份内容不同时要报错**：以前两份不同的话会各自放进安装包、各自被对应架构用到；现在只能放一份，悄悄挑一份会让另一种架构用上不是给它打的包。

### 验证

- **两份安装包逐文件对比**（Linux x64，本机）。用同一个工作区路径、同一份评估命令行包（两个目录的 sha256 相同，各 37,833,630 字节），把 main（`4fc73669`）和这个分支（`f377708b`）各完整打一次包（`scripts/release-package.sh`）：

| | main | 这个分支 | 差 |
| --- | --- | --- | --- |
| 下载包 `actspace-desktop-linux-x64.tar.gz` | 325,002,346 字节 | 287,431,254 字节 | −37,571,092 字节（−11.6%） |
| 解开之后（文件大小相加） | 780.5 MB，19,916 个文件 | 742.6 MB，19,915 个文件 | −37.8 MB（−4.8%），−1 个文件 |
| 其中 `evaluation/agent-cli-managed/` | 两份，各 37,833,630 字节 | 一份，37,833,630 字节 | −37,833,630 字节 |

  - 文件清单的差异只有这些：命令行包两份变一份；适配器的 4 份拷贝（`evaluation/` 下一份，桌面端和本机服务依赖里各一份，运行时带的插件源码副本里一份）；评估插件改过的三个文件（`replay`、`resources`、`service`）的编译产物、类型声明和源码副本。
  - 文件大小的 MB 都是 1,000,000 字节。
- **仓库自己的成品验证**（`scripts/desktop-release.mjs verify`）对这个分支打出来的下载包跑了一遍，6 条全过。
- **在打出来的安装包里**：用包里的评估插件（本机服务依赖里和桌面依赖里各一份）解析，两种架构都指向 `evaluation/agent-cli-managed/actspace-agent.tar.gz`，云端的包检查通过。
- **用真的 Harbor 0.20.0 走安装阶段**（容器是假的，只回答 `uname -m` 并记下命令）：
  - 评估服务实际生成的 4 份任务配置（云端主评估、本机主评估、两份回放）经 Harbor 自己的配置校验和 Agent 工厂构造出适配器，再走 Harbor 的安装流程，容器分别报 `x86_64` 和 `aarch64`，共 16 种组合都符合预期：发布版布局下两种架构都上传共用的那一份；只有 arm64 包时，arm64 上传 `linux-arm64/` 的包，x64 报「缺少 Linux x64 的命令行包」，并且只执行了建目录和 `uname -m` 两条命令。
  - 安装包里的适配器经同一个流程，上传的是安装包里那一份；把它真的解压出来用本机的 Node 运行，Harbor 读到的版本是 `actspace-agent 0.1.0 linux-x64`。装系统依赖和下载 Node 两条命令跳过了。
- **新用例在旧代码上失败**：评估包新加和改过的用例里有 7 条在旧代码上失败（适配器的 3 条因为参数改名，其余是找不到 `evaluationArchives`、任务配置里没有 `archives`、发布版布局下结果是「未评估」）；打包脚本的 4 条里，「只有一份」和「内容不同要报错」两条在旧脚本上失败。
- **自动化**：评估包 11 个测试文件、151 个用例通过（改之前 148）。全量和各项检查的结果见 PR。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 真实的评估没有跑：这台机器没有 Docker，也没有评估用的模型和云端凭据。上面的验证到「Harbor 构造出适配器、走完安装阶段、命令行能在解压出来的目录里运行」为止，容器里真的装依赖、下载 Node、跑题目没有验。建议合并后在有 Docker 的机器上用安装包跑一次评估。
  - arm64 的容器没有实跑，只用假容器报 `aarch64` 走过安装阶段。
  - 本机只打了 Linux x64 的安装包。macOS 和 Windows 的体积以 PR 上发布工作流的结果为准。
  - 适配器的新用例要用 Python 跑，Windows 上的结果以 CI 为准。
- **遗留**（已登记技术债）：
  - **复制出来的评估插件找不到命令行包**，改之前就这样，这次没动。评估插件是从自己的文件位置往上找应用里放命令行包的目录的；复制出来改的那一份，产物在主目录下，往上找不到应用目录。实测：把评估插件原样复制、提交之后，调用产物里的找包函数，报「找不到 Linux 命令行包」。这次改动不影响它：找目录的办法没变，副本带着自己那一版的适配器和找包逻辑，两者总是同一版。
  - 安装包里还能省的另外两处（桌面端依赖里用不到的模型 SDK、本机打包带上的 `.tsbuildinfo`）仍在技术债「构建 / 安装包体积」一行。

### 📁 Files Modified

- `packages/harness-evolution/harness-evaluation/src/resources.ts`
- `packages/harness-evolution/harness-evaluation/src/service.ts`
- `packages/harness-evolution/harness-evaluation/src/replay.ts`
- `packages/harness-evolution/harness-evaluation/actspace_agent.py`
- `packages/harness-evolution/harness-evaluation/src/test/environment.test.ts`
- `packages/harness-evolution/harness-evaluation/src/test/adapter.test.ts`
- `packages/harness-evolution/harness-evaluation/src/test/service.test.ts`
- `packages/harness-evolution/harness-evaluation/README.md`
- `scripts/package-evaluation-resources.mjs`
- `scripts/test/package-evaluation-resources.test.mjs`
- `scripts/release-package.sh`
- `docs/CICD.md`
- `docs/design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md`
- `docs/releases/feature-release-notes.md`
- `docs/exec-plans/tech-debt-tracker.md`
