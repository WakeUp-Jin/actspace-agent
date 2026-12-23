## [2026-12-23 20:45] | Task: 清理红着合并的 PR 留下的问题

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话，两个 Sonnet 子智能体做只读审查`
- **Base Model**: `Claude Opus 5.6`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 最近合并有点不够谨慎，有一些 CI 没有通过也合并了。看看会不会留下后遗症，会的话请解决。

### 🛠 Changes Overview

**Scope:** `host-lock`、`subagent`、`apps/desktop`、`ci.yml`

**Key Actions:**

- **读 Host 锁**：释放锁时先删 `owner.json` 再删目录，原来只等 20 毫秒，Windows 上机器忙时会误报锁冲突。现在记录读不出来时最多等 1 秒，仍不完整才拒绝。
- **外部子智能体工具**：引擎变为不可用时先丢掉旧句柄再等进行中的调用。原来等待超时后旧句柄留着，引擎恢复后工具不会重新注册。
- **选择引擎路径**：对话框加 `noResolveAliases`，macOS 上保留选中的软链接。
- **资源占用页**：初始结果晚到时不再盖掉已经收到的采样。
- **CI 并发**：`main` 上连着合并时，`ci.yml` 取消旧提交还没跑完的运行。两分钟内连合 6 个 PR 时，后面的任务排队 10 分钟以上，还有 macOS 任务一直没分到机器。CodeQL 和仓库基础检查不变。
- **审批用例**：等懒加载的审批卡时写明上限，和仓库其他懒加载用例一致。

### 🧠 Design Intent (Why)

查了 12-20 到 12-23 合并的 PR 和 `main` 上失败的 CI，失败分三类：GitHub 没分到 macOS 机器（和代码无关）；#249 引入、已由 #256 修好的装包名单和启动预算，以及已由 #236、#258、#259 修好的几处；还没人修的偶发失败，就是这次改的。Windows 上的锁冲突根因在产品代码里，所以改产品，不只改测试。资源占用那条偶发失败的原因是测试在订阅前就推了采样，由 #261 修；这里改的是查它时发现的另一处产品竞态，不是那次失败的原因。

另外核对了 17 个手工解过冲突的合并提交，没有发现丢失的改动；按 OSV 查了锁文件里的 1,090 个 npm 包，没有已知漏洞。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：`main` 上的取消要等合并之后连着推两次才能看到。Windows 上的锁等待只有模拟的测试，要看 CI 的 Windows job。macOS 上「选择文件」返回软链接本身，是按 Electron 的文档改的，没有在真机上点过：在「设置 › 工具 › 外部引擎」选一次 nvm 或 Homebrew 的 `codex`，看保存的路径是不是所选的那个。
- **遗留**：`CI 汇总` 还不是必需检查；`member-calls.test.ts` 在 Windows 上超时过一次。都记在技术债表里。

### 📁 Files Modified

- `.github/workflows/ci.yml`
- `packages/host/host-lock/src/index.ts`
- `packages/subagent/subagent/src/tools.ts`
- `apps/desktop/src/main/ipc/native.ts`
- `apps/desktop/src/renderer/components/settings/resources/use-resource-watch.ts`
