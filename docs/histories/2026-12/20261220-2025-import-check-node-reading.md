## [2026-12-20 20:25] | Task: 插件制品的导入核对按 Node 的读法解析，有语法错误的模块拒绝

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0，TypeScript 5.9.3）`

### 📥 User Query

> 后续项里选了「修导入核对的两个问题：没批准的 import() 能通过、合法的顶层 await 被拒绝，先写会失败的测试」，单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/composition/cordis-adapter`、`packages/core/runtime`（只有导入表形状的核对）、相关文档

**Key Actions:**

- **[解析方式]**: `cordis-adapter/src/module-imports.ts` 的 `scanModuleImports` 把模块文本放进一个 async 箭头函数体里解析，只读一遍；导入的位置减去前缀的长度。文件开头的 `#!` 一行先换成等长的空格（它只在文件开头才是注释，前面可以有 BOM）。
- **[语法错误]**: 解析器报了语法错误，或者函数体没有到文本末尾（模块自己的 `}` 提前把它关上了），整个模块拒绝，报 `Syntax error in <文件>`，不列导入。
- **[`import.defer()` / `import.source()`]**: 和 `import()` 一样核对。`import.meta` 和它的方法不算导入。
- **[去掉 `wellFormed`]**: 通过核对的模块现在都没有语法错误、都只读了一遍，所以发布和重新定位改写引用之后，新文本的导入表一律从旧表推出来。`ModuleImports.wellFormed`、`plugin-artifact.ts` 里不推表的那条分支、`default-harness.ts` 对这个字段的核对都删掉了。构建出的 `files.json` 里 72 张表少了这个字段，809 条导入和原来一样。
- **[用例]**: `tests/plugin-artifact.spec.ts` 加 5 条，`tests/plugin-artifact-import-tables.spec.ts` 改 3 条（都不是登记的守卫）。把实现换回原来的，其中 7 条失败；剩下一条（`of` 和 class 后面的斜杠）原来的实现也能过，是给以后换解析器留的。
- **[文档]**: `cordis-adapter` 的 README 写了解析方式、语法错误的规则、已知会被误拒的七种写法；技术债里去掉已解决的两项，记下两项遗留；学习文档「随机对照」一节补了「对照的另一头选什么」；发布记录加一条。

### 🧠 Design Intent (Why)

**原来的核对有三种写法看不到导入，Node 22 上都实测过：扫描列不出导入，Node 去加载了。**

| 写法 | TypeScript 原来怎么读 | Node 怎么读 |
| --- | --- | --- |
| 没有 `import` / `export` 的文件里，`await`、`{}`、`/ import("x") / + 1` 各占一行 | 文件当成脚本，`await` 是名字，第三行是正则 | `await {}` 除以一次导入 |
| `global`、`{`、`await`、`{}`、`/ import("x") / + 1`、`}` 各占一行 | `global {` 是全局作用域的类型声明，里面不会按模块重新解析 | 名叫 `global` 的表达式，后面是一个代码块 |
| `var aᲉ = 6, x = aᲉ / import("x") / 1`（U+1C89） | 不认识这个字母，报错之后把 `/ import("x") /` 猜成正则 | 合法，除以一次导入 |

另外一种是合法的模块被拒绝：顶层 `await` 后面同一行不是名字、关键字、数字或字符串时，TypeScript 先把 `await` 当名字读一遍，再当运算符从那条语句起重读一遍，把两遍拼起来。后面的语句可能出现两次，其中的共享模块引用被改写两次，写出的文本通不过随后的核对。

**为什么不是「指定按模块解析」。** 先试过：指定按模块解析，有语法错误就拒绝，导入按位置去重。`global {` 那种写法照样通过（它里面的内容不在重读的范围里）；`await`、`{}`、`/ import("./dep.mjs") / + 1` 这种合法的模块反而被拒绝，因为第一遍留下的语句带着它自己的语法错误。只要 TypeScript 还在两遍之间拼结果，就有这类问题。放进 async 函数体之后只有一遍：函数体里 `await` 在哪里都是运算符，`global {` 只在文件顶层才是声明，`import` / `export` 声明在函数体里解析时不报语法错误（报的是类型检查那一步）。

**为什么有语法错误就整个拒绝。** 出错之后解析器靠猜往下读，猜的结果不是 Node 会执行的结构。Node 认得而 TypeScript 不认得的写法也落在这里（第三种绕过就是），拒绝是唯一不用逐个枚举的办法。代价是几种合法的写法被拒绝，列在 README 里。

**为什么没有换成 acorn。** 对照时拿 acorn 当基准，发现它也有读错的地方：`await class {}` 后面的 `/`、换行之后的 `of` 后面的 `/`，它读成正则的开头，里面的 `import()` 看不到，Node 会执行（acorn 8.19.2 实测）。这两种写法现在的实现读得对，各留了一条用例。

**行为变化。**

- 有语法错误的模块，原来能发布、加载时 Node 报错，现在发布和准入时就拒绝。已经发布的制品下次准入时按新规则核对。
- README 里那七种合法写法现在被拒绝。
- 原来被拒绝的那类顶层 `await` 模块现在能发布。

**验证。**

- 用例：两个 spec 文件 22 条全过。实现换回原来的，7 条失败。
- 变异：对 `module-imports.ts` 做 15 处变异（不包进函数体、有语法错误照列、不查函数体是否到末尾、位置不减前缀、`#!` 的四种处理、结尾不加换行、不核对 `import.defer()` / `import.source()`、把 `import.meta` 或它的方法当导入、语法错误时仍列导入），每处都有用例失败。
- 和 acorn 对照（一次性脚本，不进仓库）：按语法随机生成模块再做删改，V8 当模块接受的才比。4 个种子共 500 万个文本，V8 接受 740,468 个（126,512 个带 `await`，335,689 个带导入）。漏列 0。574,270 个的导入和 acorn 看到的位置、名字完全一样；40,248 个两边都判为要拒绝；7,280 个（约 1%）是合法写法被当成语法错误，另有 110,413 个是故意放进去的新字母；8,255 个 acorn 自己解析不了。剩下 2 个是扫描多看到一处 `import()`，用 V8 核对过，是 acorn 读错。
- 在 V8 里真的执行（同一个生成器，另外 4 个种子，500 万个文本）：每个文本用 `vm.SourceTextModule` 编译、链接、执行，记下 V8 列出的静态依赖和执行到的 `import()`。V8 接受 760,749 个，扫描通过 595,392 个，其中 V8 列出静态依赖 104,787 条，129,271 个文本真的执行到了 `import()`。它去加载的名字没有一个不在表里。
- 同样两种对照跑原来的实现：和 acorn 比，20 万个文本里漏列 324 处；在 V8 里执行，2 万个文本里漏列 20 处。
- 真实代码：仓库的构建产物和依赖里 12,577 个 ES 模块（107 MB，39,796 条导入），12,426 个和 acorn 完全一样，151 个因为 `require`、`eval` 或非字面量导入被拒绝，没有一个被当成语法错误。
- 全量 `pnpm test`：119 个单元通过。`pnpm run ci`、`pnpm lint`、应用的 typecheck、`check:packages`、`check:perf-guards`、`check:test-suite`、`check:hot-path-reads`、`check:scale-tests`、`check:docs`、守卫数据检查都通过。重新构建后 Default Harness 的 72 张导入表里的导入和原来一样（809 条）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在桌面端让 Agent 真的写一个插件走一遍「检查、构建、发布、加载」；这条路径只跑了 `plugin-manager`、`runtime` 的自动化测试。
  - Windows、macOS 上没有在本机跑，靠 CI。
  - 「TypeScript 对合法 JavaScript 的读法和 V8 一致」是随机对照的结果，不是证明。生成器造不出来的写法没有测到。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md`）：
  - `Syntax error in <文件>` 不报行号和列号。
  - 对照脚本没有进仓库，TypeScript 升级后不会重跑。
  - 带 TypeScript 语法的 `.js`（类型标注、`enum`、装饰器）不算语法错误，能发布，加载时 Node 才报错。这一条原来就是这样，写进了 README。

### 学习沉淀

扩写了 `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md` 第 4 节：上一次新旧实现的随机对照 0 处不一致，但两个实现读错的地方一样，对照看不出来；基准要用运行时本身。

### 📁 Files Modified

- `packages/composition/cordis-adapter/src/module-imports.ts`
- `packages/composition/cordis-adapter/src/plugin-artifact.ts`
- `packages/composition/cordis-adapter/tests/plugin-artifact.spec.ts`
- `packages/composition/cordis-adapter/tests/plugin-artifact-import-tables.spec.ts`
- `packages/composition/cordis-adapter/README.md`
- `packages/core/runtime/src/harness/default-harness.ts`
- `packages/core/runtime/src/harness/default-harness-import-tables.test.ts`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`
- `docs/learnings/README.md`
- `docs/releases/feature-release-notes.md`
