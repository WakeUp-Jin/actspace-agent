## [2026-12-19 21:10] | Task: 脚本测试不再跑两遍；查清最慢的两个测试文件慢在哪

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 维护审计的后续项之一：拆最慢的测试文件，runtime 包的测试约 5 分钟降到 2.5～3 分钟（估计）。

### 🛠 Changes Overview

**Scope:** `scripts/test/service-domains.test.mjs`、`scripts/check-test-suite.mjs`、根 `package.json`、`docs/design-docs/agent-plugin-runtime/agent-testing.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/exec-plans/perf-backlog.md`

**Key Actions:**

- **[重复运行]**: `service-domains.test.mjs` 末尾导入了另外五个测试文件，而 `run-script-tests.mjs` 本来就会跑 `scripts/test/` 下的每个文件，所以这五个文件的 27 条用例每次 `pnpm test:scripts` 都跑两遍。去掉这五行导入；`pnpm test:agent-host:process` 原来靠这几行带上它们，改成在命令里直接写出这五个文件。
- **[检查]**: `pnpm check:test-suite` 加第 7 条规则：测试文件不导入别的测试文件。
- **[没有拆分]**: `plugin-roundtrip` 没有拆。量下来它慢在另一件事上，见下一节。
- **[文档]**: 性能清单 S1 和技术债「测试 / 耗时」按这次量到的数重写。

### 🧠 Design Intent (Why)

动手拆之前先量了每个条目的时间花在哪。`plugin-roundtrip` 每条 5.5 秒：两次原地应用（应用、还原）各约 1.45 秒，组合检查 0.96 秒，类型检查 0.51 秒，三次对话各约 0.29 秒。前三项加起来 3.9 秒，里面约 3.2 秒是同一件事：每次都用 TypeScript 把内置插件的 72 个模块重新解析一遍，这些模块一个字节都没变。

这不是测试的问题，是产品代码的行为，Host 启动时也一样（213 次解析，1.3 秒，再加 0.31 秒加载编译器，占启动的一半多）。它登记在性能清单 S1，方案要用户定，这次没有改产品代码，只在构建产物上临时打补丁量了效果，量完还原：

| | `runtime` 包单独跑 | `host-roundtrip-process` |
|---|---|---|
| 现状 | 4 分 54 秒 | 507 秒 |
| 只把 `plugin-roundtrip` 拆成四个文件 | 3 分 46 秒 | — |
| 只加进程内缓存 | 2 分 10 秒 | 300 秒 |
| 缓存加拆分 | 1 分 52 秒 | — |

只拆分达不到原来估的 2.5～3 分钟：四个文件各启动一个 Host 同时跑，4 个核占满，每个文件要 100 秒（合在一个文件里时总共 285 秒）。缓存之后再拆只多省 18 秒，却要多出四个测试文件和一套分片的约定。所以这次不拆，等 S1 定了再看。拆分的改动保留在本地分支 `cursor/split-slow-tests-4a5c`，没有推送。

第 7 条规则的理由：`node --test` 和 Vitest 都按文件收集用例，一个测试文件被另一个导入后，它的用例在两个文件里各登记一次。从输出上看不出来，只是用例数和时间悄悄翻倍。

### 验证

- 去掉导入前 `node --test scripts/test/service-domains.test.mjs` 跑 50 条、31.9 秒；去掉后 23 条、6.9 秒。五个文件单独跑仍是 27 条，全部通过。
- `pnpm test:agent-host:process`：80 条，79 条通过、1 条跳过，和改之前是同一组用例。
- `node --test scripts/test/test-suite-check.test.mjs`：13 条通过；`pnpm check:test-suite` 通过。
- `pnpm lint`、`pnpm check:docs` 通过。

### Unverified & Leftovers（未验证与遗留）

- **遗留**：`plugin-roundtrip` 和 `host-roundtrip-process` 仍然是最慢的两个文件，等性能清单 S1 的方案定下来。
- **未验证**：上表的数字都是在这台 4 核机器上量的，CI 的机器上没有量。

### 📁 Files Modified

- `scripts/test/service-domains.test.mjs`
- `scripts/check-test-suite.mjs`
- `scripts/test/test-suite-check.test.mjs`
- `package.json`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/exec-plans/perf-backlog.md`
