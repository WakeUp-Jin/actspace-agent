## [2026-12-19 20:10] | Task: 让测试删掉自己建的临时目录，并在 CI 里拦住新的遗留

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 维护审计的后续项之一：让测试清理自己留下的临时目录。

### 🛠 Changes Overview

**Scope:** 16 个测试文件和测试辅助文件、`scripts/run-with-clean-tmp.mjs`（新）、`.github/workflows/ci.yml`、`docs/CICD.md`、`docs/design-docs/agent-plugin-runtime/agent-testing.md`、`docs/exec-plans/tech-debt-tracker.md`

**Key Actions:**

- **[量]**: 给全量测试一个空的临时目录，每跑完一个单元记下新增了什么。改之前一次全量跑完剩 256 个条目、约 55 MB，来自 9 个单元：`tool-document` 79、`harness-engineer` 54、脚本与进程级测试 48、`agent-cli` 39（47 MB，里面是整份 Harness 仓库）、`agent-host` 14、`settings` 13、`workspace` 6、`runtime` 2、`connections` 1。
- **[修]**: 这些单元里建了临时目录却不删的测试都补上清理，写法跟所在文件已有的一致：`onTestFinished`、`afterEach` / `afterAll`、`try / finally`，`node:test` 的用 `t.after` 和文件级的 `after`。`workspace` 的 6 个不是测试建的，见下一节。
- **[拦]**: 新增 `scripts/run-with-clean-tmp.mjs`：给命令一个空的临时目录，命令成功后里面还剩东西就失败，并按前缀列出剩了什么。CI 的 `test-process`、`test-packages`、`test-desktop` 三个任务的 Test 步骤都经过它。

### 🧠 Design Intent (Why)

每跑一次全量测试，开发机的系统临时目录里多出两百多个目录。它们不影响测试结果，但一直攒着：Agent 一天跑几次全量，几天就是上千个目录、几百 MB，要靠系统重启或手动清。

只补清理不够，下一个新测试照样可以忘。所以同时加了检查。检查放在 CI 的测试步骤上，没有放进本地的 `pnpm test`，两个原因：

- 要发现遗留，就得把 `TMPDIR` 换成一个空目录。在 macOS 和 Windows 上换临时目录会改变路径长度（Unix 套接字有长度上限）和文件占用的行为，这台 Linux 机器验证不了，而本地入口一旦在那两个系统上出错，用户的每一次测试都会失败。
- CI 的三个测试任务都在 Linux 上，已经覆盖了全部包测试、桌面端测试和脚本测试。

检查有三条有意留下的边界：

- **工具自己放的不算。** 一类是以点开头的文件：这台机器开了 SSH 提交签名，git 每签一次名就在临时目录里留一个 `.git_signing_key_tmp*`，跟测试写得对不对无关。另一类是 `node-compile-cache`：pnpm 和 vite 的命令行入口会打开 Node 的编译缓存，Node 默认把它建在临时目录下。
- **命令失败时不检查。** 测试失败时往往来不及清理，这时再列一串遗留只会盖住真正的失败原因。
- **只看临时目录的第一层。** 测试在自己建的目录里留下什么不管，目录本身删掉就都没了。

`peer-loop` 夹具的目录不能在 `close` 里删：有的用例会关掉一个 loop，再用同一份数据重启它的端点。所以夹具把建过的目录都记下来，由文件级的 `after` 在这个文件的最后一条用例之后统一删。

`hand-seed.test.ts` 漏的是「启动预期会失败」的那条用例：清理是在启动成功之后才登记的。改成建完目录就登记，登记得最早，所以最后执行。

### 验证

- 每个改过的单元单独用一个空的 `TMPDIR` 跑，跑完目录里是空的，用例全部通过。
- `node --test scripts/test/run-with-clean-tmp.test.mjs`：5 条通过（空目录并在结束后删除、有遗留时失败并分组列出、只有点文件时通过、命令失败时返回它的退出码且不列遗留、没给命令时打印用法）。
- 全量：`node scripts/run-with-clean-tmp.mjs pnpm test`，118 个单元通过（22 分 40 秒），临时目录里没有剩下要报的条目。改之前同样的一次全量剩 256 个。
- `pnpm lint`、`pnpm check:docs`、`pnpm check:test-suite` 通过；改到的 7 个包 `typecheck` 通过。
- 第一轮 CI：六个经过检查的测试任务全部失败，每个都只剩 1 个条目 `node-compile-cache`，没有别的。本地的全量验证没遇到，是因为这台机器的环境里设了 `NODE_DISABLE_COMPILE_CACHE=1`；去掉这个变量后本地能复现。检查改成不把这个目录算成遗留。这也说明：本地环境和 CI 有差别时，本地全量通过不等于 CI 通过，检查类的改动要看 CI 的第一轮结果。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在 Windows 或 macOS 上跑的用例留不留临时目录。检查只接在 Linux 的测试任务上，`build` 任务在三个系统上跑的那些测试没有经过它。
- **遗留**：`pnpm test` 用 `GIT_CONFIG_GLOBAL` 隔离用户级 git 配置，但经产品自己的 `runGitCommand` 起的 git 拿不到这个变量（`hostChildEnv` 只放行名单里的环境变量），`@actspace/workspace` 的测试因此仍然读用户的 git 配置。已补进 `docs/exec-plans/tech-debt-tracker.md` 的「测试 / git 配置」一条。

### 📁 Files Modified

- `scripts/run-with-clean-tmp.mjs`（新）
- `scripts/test/run-with-clean-tmp.test.mjs`（新）
- `.github/workflows/ci.yml`
- `scripts/test/fixtures/peer-loop.mjs`
- `scripts/test/peer-calls.test.mjs`
- `apps/cli/src/test/artifacts.test.ts`
- `apps/cli/src/test/harness-engineer-run.test.ts`
- `apps/cli/src/test/pinned-harness.test.ts`
- `apps/cli/src/test/runtime-v2.test.ts`
- `packages/connections/connections/src/test/lifecycle.test.ts`
- `packages/core/runtime/src/harness/hand-seed.test.ts`
- `packages/core/runtime/src/test/tool-approval.test.ts`
- `packages/document/tool-document/src/test/node-ports.test.ts`
- `packages/document/tool-document/src/test/permission.test.ts`
- `packages/harness-evolution/harness-engineer/src/test/helpers.ts`
- `packages/harness-evolution/harness-engineer/src/test/state.test.ts`
- `packages/host/agent-host/src/test/space-member.test.ts`
- `packages/settings/settings/src/test/domain.test.ts`
- `packages/settings/settings/src/test/lifecycle.test.ts`
- `docs/CICD.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/exec-plans/tech-debt-tracker.md`
