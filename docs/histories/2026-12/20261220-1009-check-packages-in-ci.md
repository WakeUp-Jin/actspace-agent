## [2026-12-20 10:09] | Task: 把 check:packages 接进 CI

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> 把两个生成文件是否最新的检查接进 CI。

### 🛠 Changes Overview

**Scope:** 根 `package.json`、`scripts/generate-plugin-loader.mjs`、文档。

**Key Actions:**

- **接进 `test:scripts`**：`pnpm check:packages` 加到根 `package.json` 的 `test:scripts` 里，排在各条 `check:*` 的最后、脚本测试之前。CI 的 `test-process` 任务、本地的 `pnpm test` 和 `pnpm test:changed` 都经过这一串，三处都会跑到。
- **过期时说清楚要跑什么**：`generate-plugin-loader.mjs --check` 发现 CLI 的恢复清单过期时，原来抛一个只写着「Regenerate the recovery catalog」的异常，带一屏调用栈。现在和 `cordis.yml` 过期时一样，写出哪个文件过期、要跑 `pnpm generate:plugin-loader`，两个文件都过期时一起报。
- **文档**：`docs/CICD.md` 的 `test-process` 一条、`packages/README.md` 的「检查」一节、测试策略里 `pnpm test:changed` 一行写上这项检查在哪里跑、要先构建。V1-02 里写死的「现在 81 个说明符」去掉数字（现在是 142 个，以后还会变）。技术债里「CI / 生成文件」一条删掉。

### 🧠 Design Intent (Why)

`check:packages` 有五步。其中三步已经有脚本测试在 CI 里跑同样的检查（包边界、插件清单、actspace-docs 的生成页是否最新）。剩下两步没有任何测试或 workflow 跑到：`generate-plugin-loader.mjs --check`（`packages/core/runtime/cordis.yml` 和 CLI 的恢复清单）和 `generate-shared-modules.mjs --check`（共享模块名单）。#158（2026-12-18 合入）加了一处值导入后没有重新生成共享模块名单，就这样合进了 `main`，到 2026-12-20 才由 #176 补上。

没有只补这两步，而是把整条 `check:packages` 接进去：文档里让人跑的就是这条命令，以后往它里面加第六步也自动在 CI 里。整条命令在 4 核的开发机上约 5 秒，其中重复的三步约 3 秒。

放在 `test:scripts` 里而不是单独加一个 CI 步骤，是因为 `pnpm test` 要和 CI 跑同样的内容：只加 CI 步骤的话，本地全量通过、CI 却红。五步里有三步读 `@actspace/runtime` 的构建产物，`test-process` 任务在这之前已经跑了 `pnpm build:deps`，不能放进不构建的 `base-checks.yml`。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：无。本地跑了 `pnpm check:packages`（五步通过），分别把恢复清单和 `cordis.yml` 改旧，确认检查失败并写出要跑的命令，重新生成后两个文件和原来逐字节相同。
- **留意**：`pnpm test:changed` 每次都跑全部 `check:*`。runtime 没构建过时，`check:packages` 会在读构建产物的那一步失败，先跑 `pnpm build:deps`。构建产物比源码旧时，读构建产物的三步看到的是旧的插件清单，结果以 CI 为准；`test:changed` 原有的「dist 比源码旧」提示覆盖这种情况。

### 📁 Files Modified

- `package.json`
- `scripts/generate-plugin-loader.mjs`
- `docs/CICD.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/design-docs/自进化的方案设计/V1-02-自写插件底座-仓库与插件包.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `packages/README.md`
