## [2026-12-22 20:40] | Task: 包 README 的类别核对改成读源码

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了这一项）包 README 的类别核对改成读源码，让它在必需检查里生效。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `scripts/`（`check-package-readmes.mjs`、新文件 `plugin-catalog-source.mjs`、`rebuild-hint.mjs`、`test/package-readmes.test.mjs`）和文档。没有改产品代码，没有改工作流。

**原来的情况**（技术债表 2026-11-01 那条）：`pnpm check:docs` 里的 `check-package-readmes` 核对各能力目录 README 的包表，其中「类别」「默认」两列要对照插件清单。清单是从 `packages/core/runtime/dist/plugin-catalog.js` 读的：

- 没构建时这两列整项跳过，只打印一行提示。必需的「仓库基础检查」（`base-checks.yml`）不装依赖、不构建，所以这两列在必需检查里从来没有核对过。
- 构建比源码旧时误报。2026-12-20 用 12 月 17 日的构建配 `main` 的源码，报了 7 处对不上，重新构建后通过。

**Key Actions:**

- **新文件 `scripts/plugin-catalog-source.mjs`**：`loadPluginCatalogFromSource(repoRoot)` 从 `packages/core/runtime/src/plugin-catalog.ts` 读出 `PLUGIN_CATALOG` 和 `PLUGIN_PACKAGES_OUTSIDE_DEFAULT`。做法是让 Node 自己执行这个模块和它导入的各包 manifest，用同步的模块加载钩子（`registerHooks`）顶替构建：
  - 相对路径的 `./x.js` 读旁边的 `./x.ts`；
  - `@actspace/<包>/<子路径>` 查那个包 `package.json` 的 `exports`，把 `dist/x.js` 换成 `src/x.ts`；
  - `@actspace/cordis-adapter` 的包根读它的 `src/manifest.ts`（各 manifest 从包根拿 `defineBuiltinPluginManifest`，而包根的 index 还会加载 Cordis 运行时，那是 npm 依赖）；
  - TypeScript 用 Node 内置的 `stripTypeScriptTypes` 转成 JavaScript，和 `check-desktop-runtime.mjs` 同一个做法；
  - 其余的导入（npm 包、不存在的包、包没有导出的子路径、不存在的文件）一律拒绝，不管本机装没装，报错里有文件名和导入的是什么；
  - Node 每个进程会提示一次 `stripTypeScriptTypes` 是实验性功能。这一条提示在这里不打印（别的警告照常），所以通过时的输出还是一行。
- **`check-package-readmes.mjs`**：命令行入口改成调上面这个函数，不再读 `dist`。清单读不出来算一条失败（同一次运行里不读清单的那些检查照常报），不再跳过。去掉了「先重新构建」的提示。
- **`rebuild-hint.mjs`**：`rebuildHint(what)` 只有这一个调用方，删掉，`REBUILD_HINT` 直接写成常量；文件头的说明去掉 `check:docs` 这一项。
- **测试**（`scripts/test/package-readmes.test.mjs`，21 条，原来 15 条）：
  - 命令行的 4 条原来测的是「没构建就跳过」「构建旧了给提示」，换成 4 条新的：不装依赖不构建时两列照样核对，通过时只输出一行；旧的构建不读（README 写对了就通过；README 和旧构建对得上、和源码对不上要报）；frontmatter 在同一次运行里照常检查；清单读不出来要失败并说明原因。
  - 新加 6 条测读源码：读出行、`loaders` 和 manifest 里的开关；只有类型的导入列表不加载；4 种读不了的导入各报什么，装了 `node_modules` 也一样拒绝；从 `@actspace/cordis-adapter` 包根导入它的 `src/manifest.ts` 里没有的东西时，报错说明包根在这里读的是哪个文件；清单源码缺导出时拒绝；这个仓库自己的清单能从源码读出来、README 和它一致（有构建产物时顺带核对从源码和从构建读到的一样）。
- **文档**：`packages/README.md` 第 5 节写了读法和对 manifest 导入的限制；`docs/CICD.md` 里「仓库基础检查」的 Node 版本下限从 22.13 改成 22.15（`registerHooks`）；`CONTRIBUTING.md` 去掉「需要先构建 runtime」；技术债表那一条只留下还没做的部分。

### 📊 量法和数据

**新用例在旧代码上失败。** 先写用例和 `plugin-catalog-source.mjs`，`check-package-readmes.mjs` 不动，跑一遍（为了让旧脚本能在临时仓库里启动，这一遍多拷了 `rebuild-hint.mjs`）：当时的 20 条里 3 条失败。

| 用例 | 旧脚本的表现 |
|---|---|
| 不装依赖不构建时两列照样核对 | 退出码 0，打印 `category checks skipped … runtime not built` |
| 旧的构建不读 | 退出码 1，报 3 处对不上，末尾提示 `pnpm build:deps` |
| 清单读不出来要失败 | 只报了 1 条（包表缺一行），没有提清单 |

改完后都通过；后来又加了包根那一条，一共 21 条。

**把改动临时改坏，看用例拦不拦得住**（每次改一处，跑完改回）：

| 临时改成 | 失败的用例 |
|---|---|
| 命令行入口不报「清单读不出来」 | 1 条：清单读不出来要失败 |
| 不认识的包名交给 Node 默认的解析 | 2 条：装了 `node_modules` 也要拒绝；清单读不出来要失败 |
| `@actspace/cordis-adapter` 包根不换成 `src/manifest.ts` | 7 条，包括这个仓库自己的清单那一条 |

**在真实仓库上。**

- 读源码：一共读 77 个文件（清单、`manifests.ts`、71 个包的 `manifest.ts`、`cordis-adapter` 的 3 个文件、`harness-engineer` 的 `engineer-prompt.ts`），约 90 毫秒。读出 79 行清单和 7 个不在默认组合里的包，和构建产物里的逐字段一样（`JSON.stringify` 相等）。
- 在一个新检出里（`git worktree`，没有 `node_modules`、没有任何 `dist`）读得出来。
- 把 `packages/shell/README.md` 里 `tool-pwsh` 的类别、默认改错，`node scripts/check-package-readmes.mjs` 报出这两处，退出码 1；改回去后通过。

### 🧠 Design Intent (Why)

- **读源码，不把这一项挪到构建之后的 job**。技术债表里写了两种做法。挪过去的话必需检查里还是没有它（`CI 汇总` 不是必需的），构建比源码旧时的误报也还在。
- **执行模块，不用正则从源码里抠**。要的三样东西里，`module` 和 `loaders` 在清单的每一行上，抠得出来；「默认」要看 manifest 的 `display.defaultEnabled`，而一个 `manifest.ts` 里可以有几个 manifest（`tool-todo`、`stats-read-model`、`harness-engineer`、`tool-space`），按文件搜会认错。执行出来的对象和运行时用的是同一个。
- **不认的导入一律拒绝，装了也拒绝**。放给 Node 默认的解析的话，本机装了依赖时通过、「仓库基础检查」里失败，同一个提交两个结果。
- **`@actspace/cordis-adapter` 的包根单独处理**。各包的 manifest 都从包根导入 `defineBuiltinPluginManifest`。改成让它们从 `@actspace/cordis-adapter/manifest` 导入也行，但要动每一个 manifest 文件，这次不做。以后哪个 manifest 从包根导入了 `src/manifest.ts` 里没有的东西，这项检查会失败：Node 的报错只说「does not provide an export named …」，后面补了一句包根在这里读的是哪个文件。
- **读不出来算失败**。跳过的话，必需检查又回到不核对的状态，而且没有人会注意到。
- **不打印「实验性」提示**。`check:docs` 每次提交都跑，原来通过时只有一行。那两行提示每次都一样，看到了也没有要做的事；转换要保持的行为由用例管着。只滤这一条，别的警告照常打印。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Linux、Node 22.24.0 上跑过。路径在报错里统一成 `/`，Windows 上没有跑过这几条新用例（CI 的脚本测试只在 Linux 上跑）。
  - 「仓库基础检查」用的是 `node-version: 22`，取到的是当时最新的 22.x；没有在 22.15 这个下限版本上实际跑过。
- **遗留**：
  - `check-desktop-runtime.mjs` 用的是同一个内置转换，它还会打印那两行「实验性」提示（`scripts/ci.sh` 的输出里原来就有一次，现在还是一次）。这次没有动它。
  - `check:packages` 里还有三步读构建产物（`check-plugin-catalog`、`generate-plugin-loader --check`、`generate-actspace-docs --check`），构建比源码旧时照样会报，失败的输出里提示先重新构建。它们在 `pnpm test:scripts` 里，CI 上排在构建之后。`check-plugin-catalog` 要解析 `module` / `codec` 能不能加载，另外两步要跑生成逻辑，不是换个读法就行，这次没有动。
  - 技术债表那一条留下的部分：能力目录 README 里「包之间怎么连」一节没有脚本核对。

### 📁 Files Modified

- `scripts/plugin-catalog-source.mjs`
- `scripts/check-package-readmes.mjs`
- `scripts/rebuild-hint.mjs`
- `scripts/test/package-readmes.test.mjs`
- `packages/README.md`
- `docs/CICD.md`
- `CONTRIBUTING.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261222-2040-readme-check-from-source.md`
