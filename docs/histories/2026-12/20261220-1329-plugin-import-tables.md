## [2026-12-20 13:29] | Task: 插件制品里的模块不再每次准入都解析，Host 启动不加载 TypeScript

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 性能清单「启动」S1 的三个方案里选了 A + B：同一个进程里同样的模块只解析一次，加上内置插件的导入表在构建时生成。单独一个 PR。
>
> 做到一半先去合并手上的其他 PR，合并之后接着做完。

### 🛠 Changes Overview

**Scope:** `packages/composition/cordis-adapter`、`packages/core/runtime`、`packages/harness-evolution/plugin-manager`、`scripts/startup-budget.json`、`scripts/perf-guards.json`、`scripts/verify-service-package.mjs`、相关文档

**Key Actions:**

- **[导入表]**: 新文件 `cordis-adapter/src/module-imports.ts`。`scanModuleImports(text)` 解析一个模块，返回它的导入表：每条导入的名字和字面量在文本里的起止位置，遇到制品里不许出现的写法时记下是哪一种，另有一个 `wellFormed` 标记（没有语法错误，并且 TypeScript 只从头到尾解析了一遍）。TypeScript 在第一次调用时才 `import()`。
- **[同样的字节只解析一次]**: `plugin-artifact.ts` 的 `checkModule` 按文件的 SHA-256 取导入表，先找进程里记着的，再找调用方给的，都没有才解析。取到表之后照旧逐条核对规则。进程里最多记 1024 份，超出时丢掉最久没用到的。
- **[改写后的文本不再解析]**: 发布和重新定位要把共享模块的引用改写成 URL 或者改回名字。`wellFormed` 的模块一遍拼出新文本，同时得到新文本的导入表并记住，紧接着的准入不用再解析刚写出的文件。其余的模块照以前的办法改写，新文本在准入时解析。
- **[构建时生成]**: `runtime/scripts/build-default-harness.mjs` 把内置插件 72 个模块的导入表写进 `files.json` 的 `moduleImports`，`default-harness.ts` 读出来核对形状，交给 `publishPluginArtifact`。
- **[plugin-manager]**: `build.ts` 顶部的 `import ts` 改成只导入类型，第一次检查或构建自写插件时才加载。
- **[守卫]**: `cordis-adapter` 加 9 条用例，`runtime` 加 2 条，登记进 `scripts/perf-guards.json`。启动预算用 `--tighten` 收紧：第三方代码的上限 10,038 KB → 694 KB，名单里去掉 `typescript`。并入 `main` 之后再跑一次，模块数的上限 1,079 → 1,078，自己的代码 7,111 KB → 6,846 KB（`main` 上别的改动已经让启动时加载的自己的代码少了约 250 KB，预算当时没有跟着收）。
- **[服务包检查]**: `scripts/verify-service-package.mjs` 多核对一处，从 `cordis-adapter` 找得到 `typescript`。
- **[文档]**: `cordis-adapter` 的 README、`packages/core/README.md`、插件装配的设计文档、性能清单（S1 移到「已完成」，加 S6）、技术债（两项原本就有的问题）、发布记录、一篇学习文档扩写。

### 🧠 Design Intent (Why)

**什么没有变。** 每次准入照旧核对每个文件的 SHA-256，照旧逐条核对每条导入是否放行。变的只是什么时候解析。一个模块导入了什么只由它的字节决定，所以表按字节的哈希取。这个哈希是准入本来就要算的那个，不是为了做缓存的键另算的；发布时多算两次（源文件、改写后的文本），72 个模块合起来不到 5 毫秒。

**为什么只给 `wellFormed` 的模块推导入表。** 改写只是把一个字符串字面量换成另一个，按直觉别处的解析结果不会变。新旧实现的随机对照找出两类反例：

- 模块有语法错误。出错之后解析器怎么往下读要看后面的文本。`let x = /a] ; import h from 'host-contract';` 里正则没有结束，TypeScript 让它停在 `]`，后面是一条导入；引用换成文件 URL 之后，URL 的第一个 `/` 成了正则的结尾，下一行原本在模板字符串里的 `import "not-approved"` 变成一条真的导入。按推出来的表准入，这条导入不会被核对。
- 顶层的 `await` 后面同一行不是名字、关键字、数字或字符串时，TypeScript 先把它当名字解析，再从那条语句起当运算符重新解析一遍，把两遍的语句拼在一起。同一条导入可以在结果里出现两次，而且没有任何语法错误的报告。

所以只有「没有语法错误、只解析了一遍」的模块才推表。内置插件的 72 个模块都是这样的。

**为什么其余的模块沿用以前的改写办法。** 这次是性能改动，写出的字节、接受还是拒绝，都要和以前一样。两遍解析的模块上，以前的结果本身有问题（同一处被改写两次，合法的模块被拒绝），新旧一样，登记成技术债，不在这次改。

**为什么信构建时生成的表。** 表和它描述的代码在同一个目录里一起发布，能改表的人也能改代码。表按哈希取，代码变了就对不上，照旧解析。`cordis-adapter` 不核对表和代码是否一致，README 写明只接受和代码同一个来源的表。

**`wellFormed` 依赖 TypeScript 的两处细节。** 一处是 `parseDiagnostics`，不在公开的类型里；以后没有这个字段，就没有模块算 `wellFormed`，结果是多解析，不会放错，`runtime` 的守卫测试会失败。另一处是 `NodeFlags.AwaitContext`：只有第二遍解析出的顶层语句带这个标记。

**守卫放三层。** `cordis-adapter` 的用例数解析次数和编译器的加载次数；`runtime` 的用例核对构建出的每份表和重新解析的结果一致、发布内置插件不解析；启动预算量的是真实的 Host，以后别的代码在启动时加载 TypeScript，预算测试会报多了哪个包。

### 验证

- 并入 `main`（到 #203）之后全量 `node scripts/run-with-clean-tmp.mjs pnpm test`：119 个单元通过，临时目录里没有剩东西。受影响的五个包 `@actspace/cordis-adapter`、`@actspace/boot`、`@actspace/plugin-manager`、`@actspace/harness-control`、`@actspace/runtime` 分别是 86、47、159、51、357 条。
- 全量测试用时 13 分 56 秒，这台机器上此前几次都在 22 到 23 分钟（不是同一个提交，只看量级）。变快的是反复发布、准入内置插件的测试：「脚本与进程级测试」约 650 秒 → 326 秒，`@actspace/runtime` 约 425 秒 → 166 秒。
- 变异检查：`cordis-adapter` 的实现上 18 处，每处都有用例失败（并入 `main` 之后重跑过）。其中「调用方给的表带着不许出现的写法时不拒绝」一处，起初没有用例失败，当时判断它是等价的，理由是发布最后会核验自己写出的制品。这个判断是错的：模块里有共享模块的引用时，改写会推出一张新表，新表不带这个标记，核验用的是新表，制品就发布出去了。补了一条用例（事先做好的表那一条里，带 `require` 又导入 Host 模块的模块），它在这处变异上失败。`runtime` 上 2 处（内核、工具插件发布时不带表）和构建产物上 4 处（表少一条导入、少一份表、多一份表、表不是 `wellFormed`）都有用例失败。
- 真实的内置插件：22 个制品、72 个模块，新旧实现在同一个进程里各发布、准入、重新定位、再定位回来，制品身份、清单和每个文件的字节都相同。带表时新实现解析 0 次。
- 随机对照：新旧实现在同一个进程里处理 200 万个随机拼出的模块（8 个种子各 25 万），0 处不一致。通过核对的 92 万个里 53 万个被改写，37 万个有语法错误或者被解析了两遍，23 万个带顶层 `await` 的各种写法。对 `wellFormed` 的模块另外做了 53 万次「把引用换成刁钻的字符串」（`/`、`//`、`/*`、反引号、`${`、引号、行分隔符等），推出来的表都和重新解析的一致。把两处修复分别去掉，对照各报出不一致（3,000 个里 796 处、5,000 个里 39 处）。
- Host 启动，并入 `main` 之后量的：`main`（`f7bc1a97`）和这条分支各在自己的工作区里构建，交替各启动 7 次取中位数：

  | | `main` | 这条分支 |
  |---|---|---|
  | 启动时解析模块 | 213 次 | 0 次 |
  | 加载的模块文件 | 1,026 个 | 1,026 个 |
  | 自己的代码 | 6,512 KB | 6,520 KB |
  | 第三方代码 | 9,560 KB（11 个包） | 661 KB（10 个包） |
  | 启动到就绪 | 2.58 秒 | 0.98 秒 |
  | 就绪时常驻内存 | 295 MB | 163 MB |

  并入之前在同一个工作区里只换三个包的构建产物量过一次：2.54 秒 → 0.98 秒，270 MB → 163 MB。`main` 的常驻内存比并入前的基点高约 25 MB，把基点重新构建再量还是 270 MB 上下；这条分支并入前后都是 163 MB。差别只出现在加载 TypeScript、解析模块的旧路径上，没有查是 `main` 上哪个改动引起的。

- `runtime` 的 `plugin-roundtrip.test.ts`（同一个 Host 上连续替换 49 个条目）单独跑，只把 `cordis-adapter` 换回旧的构建产物对比：235 秒 → 92 秒。
- 并入之后 `pnpm run ci`、`pnpm lint`、`apps/*` 的类型检查、`pnpm check:packages`、`check:perf-guards`、`check:test-suite`、`check:hot-path-reads`、`check:scale-tests`、`check:docs`、`node scripts/check-startup-budget.mjs --host` 通过；`node scripts/check-guard-data.mjs --base origin/main` 报告守卫数据没有放宽。发布记录改完后，官网的解析测试和构建通过。
- 打包后的成品：这个 PR 改了 `scripts/verify-service-package.mjs`，「发布」workflow 在 PR 上按四个平台（Linux x64、Windows x64、macOS arm64、macOS x64）各打包一次，再解压成品跑原生验证，都通过。打包这一步里跑了 `verify-service-package.mjs` 新加的检查；原生验证里有「渲染端加载、Host 就绪后干净退出」和「桌面端的 Host 在全新安装上列出插件」。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：打包后的成品只在 CI 里启动过，没有量它的启动用时和内存。
- **未验证**：只在这台 Linux 机器上量过，macOS、Windows 没有量。
- **未验证**：装了自己写的插件的 Host 启动要多用多少没有量（性能清单 S6）。
- **未验证**：「`wellFormed` 的模块换掉一个字面量不影响别处的解析」靠上面的随机对照支持，没有证明。
- **遗留**：核对导入用的是 TypeScript 的解析结果，有两种写法它看不到；两遍解析的模块里同一处引用会被改写两次。都是原来就有的，新旧实现结果一样，登记在 `docs/exec-plans/tech-debt-tracker.md` 的「自写插件底座遗留」。
- **顺带发现**：TypeScript 解析个别文本时自己抛断言失败（`Debug Failure. False expression.`，200 万个随机模块里 10 个）。新旧实现都把它当成拒绝。

### 学习沉淀

扩写 `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md` 第 4 节：随机对照全部一致时，先数生成器造出过多少次会出事的输入。

### 📁 Files Modified

- `packages/composition/cordis-adapter/src/module-imports.ts`
- `packages/composition/cordis-adapter/src/plugin-artifact.ts`
- `packages/composition/cordis-adapter/src/index.ts`
- `packages/composition/cordis-adapter/tests/plugin-artifact-import-tables.spec.ts`
- `packages/composition/cordis-adapter/README.md`
- `packages/core/runtime/scripts/build-default-harness.mjs`
- `packages/core/runtime/src/harness/default-harness.ts`
- `packages/core/runtime/src/harness/default-harness-import-tables.test.ts`
- `packages/core/README.md`
- `packages/harness-evolution/plugin-manager/src/build.ts`
- `scripts/startup-budget.json`
- `scripts/perf-guards.json`
- `scripts/verify-service-package.mjs`
- `docs/design-docs/agent-plugin-runtime/agent-spec-dsh-plugin-assembly-and-agent-startup.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`
- `docs/learnings/README.md`
