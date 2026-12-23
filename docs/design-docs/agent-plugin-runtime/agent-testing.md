# Agent v2 测试策略

> 当前 v2 测试分层和最低覆盖契约。自动化通过不替代真实 Provider、Electron、Browser 或签名制品验收。

## 目标

测试应证明四件不同的事：

1. workspace package 是合法、可发布和可装载的边界；
2. Plugin Entry 在 Cordis 生命周期中能激活、提供声明服务并释放 effect；
3. Agent / Session / LLM / Tool 的领域语义在无真实外部依赖时可确定复现；
4. Desktop、CLI 和真实宿主能力没有被单元测试的 mock 假象替代。

## 分层

### 1. Package contract

仓库级 verifier 检查：

- `package.json`、`type: module`、exports 与 workspace identity；
- `src/manifest.ts`、`src/plugin.ts`；
- 产生持久事件的 package 是否提供 codec entry；
- manifest identity、Entry ID、Service / Event 声明；
- package 不通过 sibling `src/` deep import 绕过 exports；
- retired monolith、通用 `plugins/` 和 v1 生产路径不可达。

命令：

```sh
pnpm check:packages
pnpm check:package-cutover -- --strict
pnpm check:v2-legacy-removal -- --strict
```

### 2. Plugin lifecycle

每个可装载领域 package 至少有一个 lifecycle test，验证：

- manifest 与 behavior entry 可以被加载；
- 声明的 Service / Contribution 实际存在；
- 缺少 required Host capability 时 admission 失败；
- dispose 释放该插件创建的 effect；
- 重复激活或冲突 identity 按契约失败。

常见位置：

```text
packages/<domain>/<package>/src/test/lifecycle.test.ts
```

Lifecycle test 只证明该 Entry 的边界，不证明完整 Runtime shutdown。

### 3. 领域行为

重点覆盖：

- Session：Header、codec、invariant、Surface、writer lease、write-behind、repair、fork、compaction 和 golden cases；
- LLM：route、prepared request、usage、failure classification、retry、abort、credential redaction 和 adapter dispose；
- Tool Runtime：argument validation、policy、approval、dispatch checkpoint、lease、ordered commit、artifact、redaction 和 outcome-unknown；
- Agent Loop：request snapshot、tool loop、Task 插入与后台通知、Todo、abort、Compaction 与 terminal reason；
- Subagent：Preset、工具限制、child Session lineage、publication 和级联取消；
- Prompt / Context：contributor 排序、required / optional、Skill discovery、JSON-safe snapshot 和 secret rejection。

领域测试使用 fake provider、fake Host port 和 deterministic clock。除专门集成测试外，不访问真实网络、用户目录或 Chrome。

### 4. Runtime integration

`packages/core/runtime` 必须直接覆盖：

- Boot partial failure 的逆序清理；
- Host 装配返回 ready `BootedRuntimeProfile`，Harness generation 可并存并由租约管理；
- create / resume / fork / run / abort Session；
- stop accepting work；
- graceful timeout、blocker diagnostics 和 final shutdown；
- Session flush / close 与 Cordis dispose 顺序；
- `dispose()` 幂等和并发调用；
- restart-required 状态。

当前仓库的 `packages/core/runtime` 已有 Profile composition、Host service 和 Agent runtime lifecycle tests；真实宿主 quit/shutdown 仍需由 Electron/CLI process smoke 补足。不得把“无测试文件但退出码为 0”计为完整 Runtime 覆盖。

### 5. Host integration

Desktop 和 CLI 分别验证：

- managed ESM loader 能定位 packaged Runtime；
- Host capability ceiling 与实际 ports 一致；
- Desktop / CLI 使用相同 Session 与 Agent 语义；
- CLI `run` 默认 ephemeral，`--persist` / `--resume` 写 Journal；
- SIGINT、quit、reload 会触发 abort 和 drain；
- renderer 只收到 Projection DTO，不收到 secret、任意文件路径或插件前端代码。

### 6. 外部人工门禁

下面的证据不能由 fake 或静态测试替代：

- 真实 DeepSeek / Kimi / OpenRouter request 和 resume；
- Electron 主窗口、preload、IPC、reload、quit 和隔离的主目录与桌面端目录（显式设置 `ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`）；
- Chrome Extension、Native Messaging、Bridge socket 与只读 Browser action；
- macOS DMG、签名、公证、安装和首次启动；
- 固定 renderer 的浅色 / 深色、长会话、滚动和关键交互。

未完成时必须在 execution summary 中逐项记录，不能只写“测试通过”。

## Fixture 规则

- golden fixture 固定协议事实，不依赖随机时间或真实 provider；
- 临时 Session 和 artifact 使用测试临时目录，不写真实的主目录和桌面端目录（测试显式传 `ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR` 或 `--data-dir`）；用完在 `afterEach`、`onTestFinished` 或 `finally` 里删掉。CI 的测试步骤经 `scripts/run-with-clean-tmp.mjs` 跑：它给测试一个空的临时目录，测试通过后里面还剩东西就失败，并按前缀列出剩了什么；
- 启动真实 Runtime 或 Host 的用例写明时限（同包现有的写法是 `}, 60_000);`）：一次启动在空闲的 4 核机器上要 2～4 秒，Vitest 默认的 5 秒在 CI 上会超时，报出和改动无关的失败；
- 启动真实 Host 进程的用例，配置里 `listen.port` 写 0，让 Host 自己挑端口，实际端口从 `scripts/test/fixtures/host-start.mjs` 的 `waitForHostStart` 返回值里读。不要先绑一个随机端口、放掉、再把端口号写进配置：Host 几秒后才监听，这中间端口可能被别的进程占走，启动时报 `listen EADDRINUSE`；
- 每条用例开始前（`beforeEach` 之前），Vitest 会把所有 mock 的调用记录清掉，实现和返回值不动（Vitest 5 起 `clearMocks` 默认打开）。`beforeAll` 里、模块加载时、上一条用例里发生的调用，在用例里查不到：要断言它们，就在发生的地方把次数记进变量（`packages/core/runtime/src/harness/default-harness.test.ts` 的 `fetchesWhileStarting`）。反过来，用例里 `toHaveBeenCalledTimes` 数到的只有这一条用例和它的 `beforeEach` 里的调用，不用先手动 `mockClear()`；
- secret canary 必须覆盖 Session、日志、diagnostics、stdout、error 和 Projection；
- Browser、network、filesystem 和 shell 使用明确 fake port，测试名称要说明不是实机；
- 负向 fixture 与正向 package 同等重要，用于证明 verifier 能真正拒绝错误结构。

## 目录约定

优先把测试放在拥有行为的 package 内：

```text
src/test/lifecycle.test.ts
src/test/<behavior>.test.ts
src/test/golden/
```

跨 Host 的 process smoke 放在 `scripts/test/` 或对应 app 的 `src/test/`。不要建立一个能直接访问所有 package 私有实现的中央测试大包。

`scripts/test/*.test.mjs` 由 `pnpm test:scripts` 自动收集，新增的文件不用登记。需要特殊环境的用例用 `skip` 自守，而不是从入口里摘掉；自守的条件要按下一节登记。

## 测试要真的在跑

测试文件在仓库里，不等于它在跑。`pnpm check:test-suite`（接在 `pnpm test:scripts` 里，CI 每次都跑）拦下面六种「写了但没跑」和一种「跑了两遍」，例外登记在 `scripts/test-suite-manifest.json`，每条写明原因：

| 规则 | 没过时怎么办 |
|---|---|
| 每个测试文件都被某个入口收集（包的 `test` 脚本、Vitest 配置的 `include`、`scripts/test/`） | 把文件放到入口收集得到的位置，或者改入口 |
| 不提交 `.only` | 删掉 |
| 无条件的 `.skip` / `.todo` 要登记（`skipped`：文件、个数、原因） | 修好用例；修不了就登记，写明什么时候能去掉 |
| 由环境变量决定跑不跑的用例要登记（`envGates`）：CI 里设了这个变量的写 `enabledIn`，只能手动跑的写 `manual`（完整命令） | 能进 CI 就在 workflow 里设上；不能就登记手动命令 |
| 只在 Windows 或 macOS 上跑的用例，CI 要有一步在那个平台上跑它；没有的登记（`platformUncovered`） | 把包加进 `ci.yml` 里 `build` 任务对应平台的测试步骤 |
| 有 `test` 脚本却没有测试文件的包要登记（`noTests`） | 补测试；确实没有可测的逻辑就登记 |
| 测试文件不导入别的测试文件：入口会单独跑被导入的那个，导入后它的用例每次都跑两遍 | 删掉这个 `import`；要共用的代码放进不叫 `*.test.*` 的文件 |

清单只该变短。往里加一条之前先想能不能让它真的跑起来；加了就在 PR 说明里写明。加一条、把跳过的个数改大、把开关从 `enabledIn` 改成 `manual`，都会让 PR 上的「守卫数据检查」失败，要用户加标签放行（[CI/CD 说明](../../CICD.md#守卫数据检查)）。登记在案但还没解决的缺口同时记在[技术债](../../exec-plans/tech-debt-tracker.md)的「测试套件遗留」。

性能优化另有一份清单 `scripts/perf-guards.json`，登记每项做完的优化由哪些测试守着；启动时加载的代码量有预算 `scripts/startup-budget.json`。两样都只能收紧，放宽同样由「守卫数据检查」拦住，见[性能与内存约定](../../coding-standards/perf-memory-conventions.md)第 9、10 条。

## 默认验证顺序

新工作树安装依赖后，先构建工作区依赖和 CLI，再构建 Electron 主进程与预加载脚本。只跑全量测试时，依次执行 `pnpm build:deps`、`pnpm --filter @actspace/desktop build:electron`、`pnpm test`。[桌面转发](../../../scripts/test/desktop-forwarding.test.mjs)和 [Space 重启](../../../scripts/test/v2-space-restart.test.mjs)直接导入编译后的主进程模块。[Electron 编译配置](../../../apps/desktop/tsconfig.electron.json)将桌面端的 `src/main` 编译到 `dist-electron/main`，相关源码变化后要重新构建。

完整检查中，根目录的 `pnpm typecheck` 已包含 `pnpm build:deps`，桌面类型检查使用 `--noEmit`，还需要单独执行 `build:electron`。

```sh
pnpm check:docs
pnpm check:repo
pnpm typecheck
pnpm check:packages
pnpm check:package-cutover -- --strict
pnpm check:v2-legacy-removal -- --strict
pnpm --filter @actspace/desktop build:electron
pnpm test
pnpm build
```

`pnpm test` 一轮跑完静态检查、脚本测试和所有包。它默认只打印汇总：通过时一行；失败时每个没过的单元给出失败摘录、重跑命令和完整日志的位置（`logs/test/last/<单元>.log`）。要看原样输出加 `--verbose`。

整套测试在 4 核机器上要 13 分钟左右（2026-12-22 量的，各部分的耗时见[技术债](../../exec-plans/tech-debt-tracker.md)「测试套件遗留」的「测试 / 耗时」一行），开发中不要每改一点就跑全量：

| 什么时候 | 跑什么 |
|---|---|
| 写代码、修一个失败 | `pnpm test <测试文件>`（只跑这一个文件）或 `pnpm test <包名>` |
| 一段改动做完 | `pnpm test:changed`：改动的包、直接依赖它们的包、提到改动文件的脚本测试、全部静态检查（其中 `check:packages` 要读 `@actspace/runtime` 的构建产物：没构建过，或者构建之后切过分支、拉过新提交，先跑 `pnpm build:deps`，它失败时也会这样提示）。它会提示哪些包改了源码没改测试、改动的包里哪些 `dist` 比源码旧、有没有删掉测试文件或用例、有没有动到守卫的基线 |
| 提 PR 前 | `pnpm test` 全量一次；或者推上去交给 CI |

`pnpm test <包名>` 和 `pnpm --filter <包名> test` 跑的内容一样，前者输出精简，并且不读开发机的用户级 git 配置：有的测试会真的跑 `git commit`，提交签名、fsmonitor 这类配置能让它慢到超时。加 `--list` 只列出会跑什么。

macOS 上，若[覆盖率路径测试](../../../scripts/test/run-tests.test.mjs)期望 `src/a.ts`，却收到带多级 `../` 的路径，先检查 `TMPDIR`。临时仓库可能使用 `/var`，子进程却从 `/private/var` 报告同一目录。[计算相对路径](../../../scripts/test-coverage.mjs)时，两者的前缀不同。可用 `TMPDIR="$(cd "$TMPDIR" && pwd -P)" node --test scripts/test/run-tests.test.mjs` 在同一目录下复验。这个设置只对本次命令生效。

直接跑 Vitest 时（`pnpm --filter <包名> test`、包目录里的 `pnpm exec vitest run <文件>`），Vitest 5 认得出是 Agent 在跑，默认只打印失败的用例和最后的汇总；要看每个文件的结果加 `--reporter=default`。

Vitest 5 默认把每个模块转译后的结果存在仓库根目录的 `node_modules/.vitest-cache`，所有包共用这一个目录。键按模块的路径和内容、配置文件的内容算：改了哪个文件只重新转译哪个，换分支、重新 `pnpm build:deps` 之后不会读到旧的。`pnpm install` 改动了装的依赖（包括升级 Vitest）时它会整个清掉，除此之外不会自己清理（桌面端跑一遍约 60 MB，全仓库跑一遍约 290 MB）。本机第二次跑起不用再转译（桌面端一个 App 级的测试文件单独跑，5.0 秒变成 3.5 秒），CI 每次装完依赖这个目录都是空的。所以：

- 在本机量用时、复现 CI 上的超时之前先删掉它：`rm -rf node_modules/.vitest-cache`，或者在要跑的那个包里 `pnpm exec vitest --clearCache`（它连这个包上一次的结果记录一起清，那份记录决定文件的先后）。带着它量出来的不是 CI 上的用时，用例里才加载的模块（懒加载的页面、用例里的 `import()`）差得最多，见 `docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md`。
- 怀疑读到了旧的转译结果时，同样先删掉再跑；只想这一次不用它，设环境变量 `VITEST_FS_MODULE_CACHE=false`。

涉及发布时再追加：

```sh
pnpm package:agent-cli
pnpm test:agent-cli:package
pnpm package:desktop
pnpm check:browser
```

## 覆盖率

`pnpm test:coverage` 带着覆盖率把各包的测试跑一遍，只出报告，不设门槛。`pnpm test:coverage <包名>` 只跑一个包，并列出这个包里没测到的语句最多的文件。终端上只有合计和最多 15 行的表，完整的数字在 `logs/coverage/`；加 `--html` 再出一份能逐行看的网页报告。CI 每周一跑一次全量（`coverage.yml`），结果在那次运行的摘要页。

读数字前先知道它算的是什么：

- 每个包只算自己的 Vitest 测试跑到的自己 `src` 下的源码。包之间引用的是 `dist`，别的包的测试跑到的不算；`scripts/test` 下的进程级测试跑到的也不算。所以数字是下限：进程入口、worker 文件、主要靠启动整个 Host 来测的插件，在这里会偏低甚至是 0。给一个文件补测试之前，先看别处是不是已经测到了。
- 看语句、分支、函数，不看行。这个仓库常把几条语句写在一行，一行里有一条跑到，这一行就算测到了，按行算会偏高。2026-12-19 量到的是行 86.3%、语句 81.1%。
- 和以前的数字比之前，先看中间有没有升级过 Vitest。2026-12-22 从 4.1 升到 5.1 时，同一份源码逐个文件比过（全量 2,020 个文件，1,983 个完全相同），差别有三类，都不是少跑了代码：Vitest 5 不再把 `const x = 导入的对象.属性` 这种只取成员的语句计入，全仓库少了 37 条语句；`React.lazy` 后面的页面这类在用例里才加载的文件，Vitest 4 报的数字本来就会错位、每次运行还不一样，Vitest 5 连跑四遍完全相同；另有 3 个文件两个版本上都在相邻的两个数之间来回。同一天桌面端要 DOM 的测试换到了 vmForks 池：807 个文件的语句、分支、函数总数都没变，测到的个数在 10 个文件上和换池之前差几条（合计多约 10 条语句），连跑三遍之间有 2 个文件差 1 条。差的都是没有断言守着、顺带跑到的路径：用例结束前界面走到了哪一步，换池之后有早有晚。
- 带着覆盖率跑会慢，启动 Host 的用例最明显，个别会撞时限：`@actspace/runtime` 的 `context-bundle.test.ts` 单独跑，不带覆盖率 20 秒，带着 59 秒，全量里撞过它自己设的 60 秒时限。有用例没过也照样出数字，这些包的数字会偏低一点；用例过没过以 `pnpm test` 为准。2026-12-19 在 4 核机器上全量跑了 23 分钟；同一天 GitHub 上第一次运行是 36 分钟，数字和本地一样，有 4 条用例超时（`@actspace/runtime` 3 条、`@actspace/plugin-manager` 1 条），运行是绿的，带一条提醒。

## 完成判定

一项 Agent 后端改动只有同时满足以下条件才可写“自动化完成”：

- 对应 package contract 与 lifecycle test 通过；
- 领域行为有正向和关键失败用例；
- Host integration 没有绕过 Profile Bootstrap 或 App Bundle Service；
- 文档与 package exports / manifest 一致；
- 未验证的真实外部边界被明确列出。

## P5 测试迁移与运行顺序

旧测试按保护行为迁移，不因旧内部 API 删除就删掉行为保护。P5 迁移后，checkpoint 由必需 Service 的测试保护（服务缺失或写入失败时不能继续），工具中间件夹具由原生 Cordis pre / post 插入点测试接替，Host 装配与退出由 `packages/host/agent-host` 的生命周期与 bootstrap 测试保护。存储行为迁入 agent-host，CLI 保留接入与真实进程回归；组合/Run 租约原测试保留。

先构建依赖闭包，再跑消费 dist 的测试；`pnpm typecheck` 自带构建步骤，不与这类测试并发运行。事件目录从源声明生成，校验具体成员，不硬编码过时的总数。

真实 Computer Use 默认委派 `gpt-6.1-sol`，逐项区分通过、失败与未覆盖；不能用静态/进程测试替代界面验收。P5 按用户要求在启动 CU 前暂停交接。
