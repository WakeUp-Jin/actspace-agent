## [2026-12-20 11:12] | Task: 启动 Host 的测试不再自己挑端口

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> （在后续事项里选了这一项）启动 Host 的测试抢端口的竞态，单独一个 PR。

### 🛠 Changes Overview

**Scope:** `scripts/test/` 下启动真实 Host 进程的测试和夹具、测试策略文档。

**Key Actions:**

- **配置里写端口 0**：`scripts/test/` 下有 10 处是先绑一个随机端口、放掉、把端口号写进 Host 配置再启动 Host。现在配置里都写 `port: 0`，由 Host 自己挑。
- **端口从就绪行里读**：`scripts/test/fixtures/host-start.mjs` 的 `waitForHostStart` 原来只等输出里出现 `hostId`。现在它解析 `actspace host serve` 就绪时打印的那一行，把 `hostId`、`address`、`port`、`state` 交回来，另带一个 `stderr()` 读 Host 到目前为止写的 stderr。原来自己写等待逻辑的三处（`host-roundtrip-process`、`space-host-rpc-acceptance`、`fixtures/plugin-edit-host.mjs`）改用它，时限作为参数传进去。
- **重启的用例每次重新读端口**：`host-lifecycle-process`、`host-blocked-process`、`host-receipt-process`、`host-tools-process`、`host-subagent-drain-process` 里同一个配置会启动几次，每次启动后都从返回值里更新端口。
- **夹具自己的测试**：新增 `scripts/test/host-start-fixture.test.mjs`，用假的子进程测三件事：就绪行分几块到、前面有别的提到 `hostId` 的行时照样读出端口；Host 没监听就退出时，错误里带它写的 stderr；超过时限时报超时。
- **文档**：`agent-testing.md` 的「Fixture 规则」加一条：配置里端口写 0，实际端口从 `waitForHostStart` 读，不要先绑再放。

### 🧠 Design Intent (Why)

起因是 CI 上 `host-roundtrip-process.test.mjs` 的一条用例失败过一次，Host 启动时报 `listen EADDRINUSE`。用例拿到的端口号在放掉之后、Host 监听之前这几秒里没有人占着，同一台机器上并行跑的其他测试进程也在要随机端口，偶尔会要到同一个。

Host 本来就支持端口 0（桌面端启动的 Host 一直这样用），也会在就绪行里打印实际监听的端口，所以不用改产品代码，测试改成读这一行就没有那段空窗了。

几处取舍：

- **就绪行要能解析、带端口才算**。原来的写法是输出里出现 `hostId` 这几个字就算启动完成。现在要读端口，一行只到了一半、别的行提到 `hostId`、或者有 `hostId` 但没有端口，都不能当成就绪。
- **重启后的端口会变**。原来重启用的是同一个端口号；现在每次由 Host 重新挑，用例里的 `port` 变量跟着更新。这些用例测的是重启后会话和队列还在，不依赖端口不变。
- **没有加静态检查**。想过加一条「测试里不许先绑再放」的检查，但有四个地方是有意这样用的（见下面的遗留），检查要带一份例外名单，不如把规则写在夹具的注释和测试策略里。

### Unverified & Leftovers（未验证与遗留）

- **验证**：改到的 11 个进程级测试文件加上夹具测试在本地 Linux 上整组跑过（`pnpm test` 加 12 个文件路径）：78 条用例全部通过，用时 8 分 50 秒。夹具测试做过变异检查，八种改法每一种都有用例失败：把 `waitForHostStart` 改回只看有没有 `hostId`、不要求带端口、解析失败不跳过、就绪后不摘 exit 或 stdout 的监听、超时或退出的错误里不带 stderr、`stderr()` 不再更新。手动模式的 Host 配 `port: 0` 启动、`host status` 报出实际端口，单独手动确认过。
- **未验证**：没有在 Windows 和 macOS 上跑。这些文件只在 CI 的 Linux 任务（`test-process`）里跑，三个系统的 `build` 任务里不跑它们。
- **说不上「修好了」的地方**：这个失败在 2026-12-18 到 12-19 两天的 CI 运行里只见到 1 次，本地没有复现过；改完之后那段空窗不存在了，但没法靠多跑几次来证明。
- **有意没改的四处**：`v2-member-approval.test.mjs`、`v2-call-execution.test.mjs`、`fixtures/paired-services.mjs`、`fixtures/forward-host.mjs`。它们第一次启动用的就是端口 0，之后重启时要回到同一个端口（对端记着这个地址），这是被测的场景本身。重启的那一下端口短暂空着，理论上也可能被占，没有见过失败。
- **技术债**：这一条登记在 [#189](https://github.com/WakeUp-Jin/actspace-agent/pull/189) 分支的技术债表里（「测试 / 偶发失败」的第二条），`main` 上还没有。两个 PR 都合并之后要把那一条删掉。

### 📁 Files Modified

- `scripts/test/fixtures/host-start.mjs`
- `scripts/test/fixtures/plugin-edit-host.mjs`
- `scripts/test/host-start-fixture.test.mjs`（新增）
- `scripts/test/host-process.test.mjs`
- `scripts/test/host-lifecycle-process.test.mjs`
- `scripts/test/host-blocked-process.test.mjs`
- `scripts/test/host-receipt-process.test.mjs`
- `scripts/test/host-tools-process.test.mjs`
- `scripts/test/host-subagent-drain-process.test.mjs`
- `scripts/test/host-subagent-fork-cache-process.test.mjs`
- `scripts/test/host-roundtrip-process.test.mjs`
- `scripts/test/space-host-rpc-acceptance.test.mjs`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
