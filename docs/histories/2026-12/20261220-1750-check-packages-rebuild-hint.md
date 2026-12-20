## [2026-12-20 17:50] | Task: 读构建产物的检查失败时提示先重新构建

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> 改脚本：`check:packages` 里读构建结果的三步失败时，提示先跑 `pnpm build:deps`。

### 🛠 Changes Overview

**Scope:** `scripts/` 下三个检查脚本、一个共用的小模块、一份脚本测试、文档。

**Key Actions:**

- **失败时多一句提示**：`check-plugin-catalog.mjs`、`generate-plugin-loader.mjs --check`、`generate-actspace-docs.mjs --check` 失败时，输出末尾说明这项检查读的是构建产物，改过源码、切过分支或拉过新提交之后还没重新构建的话，先跑 `pnpm build:deps` 再重跑。
- **生成文件过期时先构建再生成**：两个生成脚本的 `--check` 原来只说「运行 `pnpm generate:…`」。现在先说重新构建，重新构建之后还过期再重新生成，并写明顺序不能反。
- **没构建过时只说一句**：三个脚本找不到构建产物时，打印「找不到构建产物 …：先跑 pnpm build:deps」后退出，不再带调用栈。文档生成脚本原来的提示写的是另一条构建命令，统一成 `pnpm build:deps`，并且在读 SDK 源码之前就检查。
- **共用的几句话**放在 `scripts/rebuild-hint.mjs`，三个脚本都从这里取。
- **测试**：`scripts/test/rebuild-hint.test.mjs` 把脚本拷进临时目录，摆出没构建过、构建产物比源码旧两种样子，逐个跑三个脚本看输出，共六个用例。插件清单那一例还把构建产物换成新的再跑一次，确认同一份源码随即通过。
- **文档**：`packages/README.md` 的「检查」一节、测试策略里 `pnpm test:changed` 一行写上构建比源码旧时怎么办；技术债里 README 检查那一条补上同类误报。

### 🧠 Design Intent (Why)

`check:packages` 在 2026-12-20 接进了 `pnpm test`、`pnpm test:changed` 和 CI。CI 每次都先构建，没有这个问题。本地不一样：切分支或拉新提交之后不一定重新构建，这三步就拿旧的插件目录去比新的源码。

复现：用 12 月 17 日的提交构建，再把源码换成 `main`，不重新构建。

- 插件清单检查报 3 个新加的 Windows 插件包「既不在清单里也不在清单外名单里」。
- `generate-plugin-loader --check` 报 CLI 的恢复清单过期，让人运行 `pnpm generate:plugin-loader`。照做之后恢复清单少了这三个插件的 3 行，而且 `--check` 随即通过。
- `generate-actspace-docs --check` 报 5 页过期、3 页「不再生成，应删除」，让人运行 `pnpm generate:actspace-docs`。照做会删掉三个新插件的页、改动另外 5 页。

三处的输出都没提构建。后两处更麻烦：照提示做，检出里正确的生成文件被旧内容盖掉，本地检查变绿，要到 CI 才红。所以生成脚本的提示不只是加一句，而是把顺序改成先构建、再生成。

`pnpm test:changed` 原有的「dist 比源码旧」提示不覆盖这种情况。它只看这次改动里的包，比的是改动的源文件和 `dist` 的修改时间；合入 `main` 或切分支带来的旧构建不在这次改动里。

几个取舍：

- **每次失败都提示，不去判断构建是不是真的旧。** 这三步的结果只有在构建是新的时才作数，所以失败后先确认构建总是对的第一步。靠修改时间判断不可靠：源码文件的时间变了而内容没变时（比如切到别的分支再切回来），重新构建不会改输出文件的时间，刚构建完也会被判成旧的；清单还要读七十多个插件包的 manifest，只比一两个文件也不够。提示写成带条件的一句话，刚构建过的人可以直接看上面的失败内容。构建没变时重跑一次 `pnpm build:deps` 约 17 秒。
- **提示写在每个脚本自己的失败输出里，不在外面包一层。** 这几个脚本有多个入口：`pnpm check:packages`、`pnpm check:plugin-catalog`、脚本测试里直接 spawn、手工运行。
- **没构建过只检查文件在不在。** 构建产物在、但它导入的别的包缺了这种情况，仍然按原样抛出，那条报错里有缺的是哪个模块。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：新测试在改动前的三个脚本上 6 例全部失败，改动后通过。按上面的办法重放：旧构建下 `pnpm check:packages` 和 `pnpm test:changed` 的失败摘录里都有这句提示；`pnpm build:deps` 之后两者通过。
- **未验证**：新测试只在 Linux 上跑过。CI 的脚本测试也只在 Linux 上跑。
- **遗留**：`pnpm check:docs` 里的包 README 检查同样读构建产物，旧构建下报了 7 处类别、默认对不上，输出里没有提示。它大部分检查项和构建无关，提示不能照搬到每次失败上，这次没动，已补进技术债「文档检查」那一条。
- **留意**：单独跑 `scripts/test/actspace-docs.test.mjs` 这类读构建产物的脚本测试时，旧构建下的断言失败不带这句提示；在 `pnpm test`、`pnpm test:changed` 里，`check:packages` 会同时失败并给出提示。

### 📁 Files Modified

- `scripts/rebuild-hint.mjs`
- `scripts/check-plugin-catalog.mjs`
- `scripts/generate-plugin-loader.mjs`
- `scripts/generate-actspace-docs.mjs`
- `scripts/test/rebuild-hint.test.mjs`
- `packages/README.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/exec-plans/tech-debt-tracker.md`
