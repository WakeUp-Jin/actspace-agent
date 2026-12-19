## [2026-12-19 19:22] | Task: 重新生成共享模块清单，让 check:packages 通过

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 和 pnpm。重建工作区依赖后跑检查和相关包的测试`

### 📥 User Query

> 把过期的 shared-modules.generated.ts 重新生成，让 pnpm check:packages 在本地通过。

### 🛠 Changes Overview

**Scope:** `@actspace/runtime`（`packages/core/runtime`），只有生成文件。

**Key Actions:**

- **重新生成清单**：跑 `node scripts/generate-shared-modules.mjs`。只变一行：`@actspace/sandbox/node-ports` 的 `from` 从 `@actspace/tool-pwsh` 变成 `@actspace/sandbox-appcontainer`。142 个说明符没有增减。

### 🧠 Design Intent (Why)

`760a8448`（2026-12-18）让 `@actspace/sandbox-appcontainer` 值导入了 `@actspace/sandbox/node-ports`。同一个说明符被几个包引入时，生成器按包名排序取第一个记为 `from`，`sandbox-appcontainer` 排在 `tool-pwsh` 前面，清单要跟着变，那次没有重新生成。`pnpm check:packages` 的五步因此停在第四步，排在后面的 `generate-actspace-docs.mjs --check` 一直跑不到；这次跑到了，它是最新的。

这一行不改变运行时行为：

- Host 先从 runtime 包解析说明符，解析不到才从 `from` 那个包出发。`@actspace/sandbox` 是 runtime 的直接依赖，这一项走的是前一条路，用不到 `from`。
- 共享模块名单的摘要（`hostDigest`）只由说明符和文件哈希算出，两样都没变，用户自写插件的产物不会因此重建。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有重新打包桌面端，也没有在安装态里启动。依据是按运行时的规则（先 runtime、再 `from`）把 142 项各解析一遍，重新生成前后解析到的文件和内容哈希完全相同；读这份清单的测试（runtime 的 `plugin-paths`、`default-harness`，`official-skills` 的模板测试，`plugin-manager` 全部 159 例，脚本测试 `plugin-sources`）都通过。
- **遗留**：`check:packages` 不在 CI 里，也不在 `pnpm run ci` 里，只靠本地手跑，所以这份清单过期了也能合进 `main`（这次是随 #158 合入的）。这次按要求只重新生成，没有改 CI，登记在技术债「CI 与工程化遗留」。顺带看到 [V1-02](../../design-docs/自进化的方案设计/V1-02-自写插件底座-仓库与插件包.md) 里写的「现在 81 个说明符」已经不对（现在 142 个），没有动，记在同一行。
- **CI**：PR 的 CI 连着两次红在和这次改动无关的用例上：第一次是 runtime 的 `session-storage-boot.test.ts` 超时（5010 毫秒，上限 5000），第二次是脚本测试 `desktop-forwarding.test.mjs` 里一条用例报 `SESSION_WRITER_LOCKED`。两条在别的分支上都出现过，证据和后续动作记在技术债「CI 与工程化遗留」；两条用例都没有改。

### 📁 Files Modified

- `packages/core/runtime/src/harness/shared-modules.generated.ts`
- `docs/exec-plans/tech-debt-tracker.md`
