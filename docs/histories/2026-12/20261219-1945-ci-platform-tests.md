## [2026-12-19 19:45] | Task: 把只在 Windows、macOS 上跑的用例和 SSH 隧道用例接进 CI

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 维护审计的后续项之一：把 CI 没覆盖平台的 12 个测试文件和 SSH 那组用例接进 CI。

### 🛠 Changes Overview

**Scope:** `.github/workflows/ci.yml`、`scripts/test-suite-manifest.json`、`scripts/agent-cli/fetch-ripgrep.mjs`、三个测试文件、`docs/CICD.md`、`docs/exec-plans/tech-debt-tracker.md`

**Key Actions:**

- **[CI / Windows]**: `build` 任务在 Windows 上多跑五个包（`engine-driver`、`tool-fs-search`、`harness-repo`、`skill`、`workspace`）和两个脚本测试（`dev-process-runner`、`fetch-ripgrep`），桌面端那一步加上 `run-git`。文件搜索的测试要真实的 `rg`，用仓库自己的 `fetch-ripgrep.mjs` 下载固定版本并校验。
- **[CI / macOS]**: `build` 任务在 macOS 上多跑 `electron-runtime-integrity`。
- **[CI / SSH]**: `test-desktop` 设 `ACTSPACE_TEST_SSH=1`，`remote-host-ssh.test.ts` 起一个隔离的真实 sshd 测 SSH 隧道。
- **[清单]**: `platformUncovered` 从 13 个文件减到 1 个（要真实音频设备的 `speech-playback.test.ts`），`ACTSPACE_TEST_SSH` 从「只能手动打开」改成「CI 里打开」。
- **[接进去后查出来的三处问题]**: 见下一节。

### 🧠 Design Intent (Why)

这些用例写了 `skipIf(process.platform !== "win32")` 之类的条件，而跑它们所在包的 CI 任务只有 Linux，所以它们从来没有在 CI 里跑过。接进去之后三处立刻失败，都不是新引入的：

1. **SSH 隧道用例在 Linux 上起不来。** 测试自己起的 sshd 开着 `StrictModes`，临时目录的权限过不了检查，登录被拒；另外它固定等 300 ms 就开始连，慢机器上 sshd 还没开始监听。夹具改成 `StrictModes no`（这个 sshd 只监听本机、只活在这条用例里），并且改成探测到端口能连再开始。
2. **引擎探测的两条 Windows 用例按短路径比对。** 探测器返回真实路径，用例拿 `tmpdir()` 拼期望值；GitHub 的 Windows runner 上 `tmpdir()` 是 8.3 短路径（`RUNNER~1`），两边对不上。用例改成先取临时目录的真实路径，产品代码没动。
3. **`fetch-ripgrep.mjs` 在英文 Windows 上解不开中文路径下的压缩包。** Windows 自带的 `tar.exe` 按系统代码页读参数，代码页表示不了的字会变成 `?`。脚本原先把压缩包和解压目录的绝对路径都交给它，所以仓库或临时目录的路径里有中文、系统又不是中文代码页时，下载 `rg` 这一步会失败。这条用例的名字就是「在 Unicode 路径下」，它在中文系统上一直通过。修法是不再给 `tar` 任何绝对路径：解压目录建在缓存目录里并设成工作目录，压缩包写成相对路径。用例造压缩包的那一行有同样的问题，一并改了。

第 3 条是脚本的缺陷，不是用例的环境假设，所以改的是脚本。把用例里的目录名换成英文也能让它通过，但那样就不再测「Unicode 路径」了。

Windows 那一步加了 `--no-bail`：pnpm 默认在第一个失败的包停下，第一轮就因此没看到后面三个包的结果。

平台专属的用例没有另开一个任务，放在 `build` 里：三个系统的机器、依赖安装和构建产物那里都是现成的，另开任务要把这些重做一遍。`pnpm check:test-suite` 解析的也是这个任务，新写的平台专属用例没接进来会被它报出来。

### 验证

- 第一轮 CI（`ec7dba34`）：`桌面端测试 (1/3)` 里 `remote-host-ssh.test.ts` 真的跑了并通过；macOS 的 `electron-runtime-integrity` 通过；Windows 上 `tool-fs-search` 用下载来的 `rg` 通过，`engine-driver` 失败（上面第 2 条）。
- 第二轮 CI（`fadba0e8`）：Windows 上五个包全部通过，`dev-process-runner` 通过，`fetch-ripgrep` 的 Windows 用例失败（上面第 3 条）。
- 本地（Linux）：`node --test scripts/test/fetch-ripgrep.test.mjs` 通过；用改后的脚本真实下载一次 Linux 版 `rg`，校验、解压、运行正常，缓存目录里没有留下解压目录。`ACTSPACE_TEST_SSH=1` 跑 `remote-host-ssh.test.ts` 通过。
- `pnpm check:test-suite`、`pnpm check:docs` 通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：第 3 条的修复在 Windows 上的结果，本地没有 Windows 机器，要看这次提交触发的 CI（Windows 任务里既有真实下载，也有那条 Unicode 路径用例）。结果写在 PR 里。
- **遗留**：`speech-playback.test.ts` 要真实音频设备，CI 跑不了，仍登记在清单和 `docs/exec-plans/tech-debt-tracker.md` 的「测试 / 手动开关」里。

### 📁 Files Modified

- `.github/workflows/ci.yml`
- `scripts/test-suite-manifest.json`
- `scripts/agent-cli/fetch-ripgrep.mjs`
- `scripts/test/fetch-ripgrep.test.mjs`
- `scripts/test/desktop-service/remote-host-ssh.test.ts`
- `packages/external-engine/engine-driver/src/test/host-capabilities.test.ts`
- `docs/CICD.md`
- `docs/exec-plans/tech-debt-tracker.md`
