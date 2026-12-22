## [2026-12-21 23:25] | Task: 守卫数据检查补上三种看不出来的放宽

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> （在后续事项里选了这一项）守卫数据检查补上三种现在看不出来的放宽：检查脚本里的例外名单、perf-allow 注释、从 test:scripts 里拿掉检查。

### 🛠 Changes Overview

**Scope:** `scripts/check-guard-data.mjs` 和它的测试，五项检查的失败提示，文档。产品代码没有改。

**Key Actions:**

- **检查脚本里的例外名单**：`scripts/check-guard-data.mjs` 新增 `EXCEPTION_LISTS`，登记了 20 个脚本里的 38 份名单（各项检查的 `ALLOWED`、不扫描的目录、整份不查的文件、密钥扫描的放行写法和排除路径、脚本测试的排除名单等）。名单里多一个值、条目里的数字（`count`）变大算放宽；名单找不到了、整个脚本被删也报。一条换成另一条也算多了一个值，少了的一并列出。少一项、改 `reason`、改注释和排版、换引号、条目跟着文件改名不算。
- **检查入口**：根 `package.json` 的 `test:scripts` 少跑一条命令算放宽。`pnpm x` 按 x 那条脚本的内容展开到底，所以 `check:packages` 里少一条也算；去掉 `--check`、`--strict` 这类参数算换了一条，新旧一起列出。`scripts/ci.sh` 和它调用的 shell 脚本里，少了一行对 `scripts/` 下脚本的调用也算，报在原来写着这一行的文件上。
- **`perf-allow` 注释**：`packages/`、`apps/` 下的 TypeScript 源码，一个文件里 `perf-allow: 理由` 注释变多算放宽。文件改名跟着认，还没加进 git 的新文件也算。
- **失败提示**：路径包含、核心事件写入、服务取用、过渡期命名四项检查提示「记进 `ALLOWED`」的地方，高频路径读写检查提示写 `perf-allow` 的地方，各加一行：这样改算放宽，先得到用户同意，PR 上的守卫数据检查会报出来。
- **文档**：`docs/CICD.md` 的「守卫数据检查」加一张表（三种改动各怎么算放宽）、新名单怎么登记，「看不出来的放宽」改成现在还剩什么。协作约定、贡献说明、PR 模板、性能与内存约定第 2、8 条各补一句。技术债「守卫 / 放宽要同意」一条改成还剩什么。

### 🧠 Design Intent (Why)

这三种改动和放宽守卫数据的效果一样：对应的检查少管一处，而那项检查自己照样通过。它们不在数据文件里，原来的比对看不到。其中两种还是检查失败时提示里写着的出路（「记进 `ALLOWED`」「写 `perf-allow`」），Agent 照着做，CI 就绿了。

几处取舍：

- **名单只拆词，不执行**。CI 里检查脚本的源码是 PR 给的，`import` 或 `eval` 它就等于让 PR 替自己放行。所以把 `const 名字 = …`（shell 是 `名字=(…)`）到声明结束的这一段拆成字符串、正则、数字和名字，再比两边各有哪些值。
- **按登记的名字找名单，不按名字猜**。哪份名单是「多一项少管一处」要人判断：`check-frontend-theme-colors.mjs` 的 `REQUIRED_LITERAL_EXCEPTIONS` 名字像例外名单，其实是必须留着的名单，多一项是多管一处；`run-with-clean-tmp.mjs` 的 `TOOL_ENTRIES` 名字不像，却是例外名单。规则表（`RULES`、`OLD_NAMES`、`forbidden` 之类）方向相反，不登记。为了不漏掉以后新加的名单，测试会扫 `scripts/check-*`、`scripts/run-*`：名字里带 allow、exempt、exception、exclude、skip、ignore 的名单没登记就失败。
- **数字按条目比**。`{ file, count }` 这种条目，`count` 变大才算放宽。只比「名单里有哪些值」的话，把一条的 `count` 从 2 改成 1（收紧）会被当成多了一个 `count: 1`；两条的次数对调又看不出来。所以数字字段按「同一个对象里的其他字段」认是哪一条，再比大小。第一版没有这样做，是自己写的用例（次数改小不该报）失败后改的。
- **`perf-allow` 按文件数个数**，不是「带注释的那两行有没有变」。按后者的话，被豁免的那一行改个变量名也要放行；仓库里现在有 39 处，分在 15 个文件里，`packages/im/subscription/src/service.ts` 一个文件就有 18 处。代价写在下面的遗留里。
- **检查入口比的是命令的文字**。一条命令原来有、现在没有就报，不去判断换上的那条是不是等价，把新加的一并列出来给人看。
- **认改名用同一套办法**：名单里的路径多数从仓库根写起，两项前端检查的从渲染端目录写起，脚本测试的排除名单只写文件名，三种都按 git 认出的改名对应。
- **没有把工作流文件放进来**。理由和上一次一样：Dependabot 每周改里面的 action 版本，发布工作流也常改，逐行比会一直误报。

### Unverified & Leftovers（未验证与遗留）

- **这个 PR 自己的守卫数据检查是红的**：它改了 `scripts/check-guard-data.mjs`，CI 用目标分支上的那份判断，报「判断放宽的脚本改了」这一处。本地用同样的办法比过，只有这一处。要用户看过后加 `允许放宽守卫` 标签才通过；Agent 不加。
- **合并后才生效**：CI 每次都拿 PR 和当时的 `main` 合出来的结果判断，用的是 `main` 上的脚本。所以新规则合并后，已经开着的 PR 不用自己合并 `main`，下一次触发这个工作流（再推一个提交，或者加、去一个标签）就按新规则比。
- **在真实的 GitHub 上没有跑过新规则**：CI 用的是目标分支上的旧脚本。本地把工作流里那一步的 shell 原样取出来，在临时仓库里造出 PR 的 merge commit 跑过（`scripts/test/guard-data-check.test.mjs` 的最后一条，加了例外名单和 `perf-allow` 两种）；在本仓库里临时加了五处放宽（`ALLOWED` 多一条、一条的 `count` 加一、`test:scripts` 少一步、`ci.sh` 去掉 `--strict`、一个源码文件多一处 `perf-allow`），真的跑 `pnpm check:guard-data`，五处都列出来了，用时 0.2 秒，然后撤掉。另外按 Actions 的检出方式试了一次：造出 #227 合进它分叉点的合并提交，浅克隆（`--depth 2`）出来，把新脚本放在仓库外、带 `--base HEAD^1` 跑，报的是下面那一处；再往克隆里的一个源码文件加一处 `perf-allow`、新建一个带 `perf-allow` 的文件，两处也都报了。
- **在开着的 PR 上试跑了新规则**（2026-12-21，各自和它与 `main` 的分叉点比）：#220、#229、#230、#232、#233 没有报。[#227](https://github.com/WakeUp-Jin/actspace-agent/pull/227) 报一处：`scripts/check-frontend-theme-colors.mjs` 的 `LITERAL_ALLOWLIST` 多了 `components/ui/Switch.tsx`，同时少了 `components/composer/ModelPicker.tsx` 和 `components/settings/SettingsPrimitives.tsx`。那个 PR 把开关抽成了一个基础组件，白色滑块的例外跟着从两处并成一处；现有的检查看不到这一处。第一版只报「多了」，看不出是换了一条，试跑之后加上了「同时少了」。这个 PR 不是这条任务的，没有动它。它在这条任务的 PR 开出来十几分钟后合并进了 `main`（2026-12-21 23:46），所以这一处以后不会再报：之后的 PR 都是和已经带着新名单的 `main` 比。
- **反向检查**：把新代码逐处改坏，共 18 处，每一处都有用例失败，改回去后通过：数字变大不报、数字不按条目比、不忽略 `reason`、名单里的路径不认改名、不认从渲染端目录写起的路径、不认只写文件名的脚本测试、检查脚本自己改名后读不到、名单找不到不报、不认 shell 的 `#` 注释、不认正则、不展开 `pnpm x`、不跟进被调用的 shell 脚本、把注释掉的行当成还在跑、一个文件多一处 `perf-allow` 不报、改名的源码不和旧路径比、不看没加进 git 的文件、不是源码的文件也数 `perf-allow`、目标分支的文件只列到 `scripts/` 一层。其中「不认只写文件名的脚本测试」第一次改坏时没有用例失败，补了用例之后才失败。
- **仍然看不出来的**（完整列表在 `docs/CICD.md`「守卫数据检查」末尾）：
  - 检查脚本里名单之外的改动：规则本身、扫描范围、写在判断里的豁免，名单声明之后再往里加（`ALLOWED.push(…)`），名字不像例外名单又没登记的新名单。
  - 不带数字的名单里，同一个值从一条挪到另一条。
  - 已经带 `perf-allow` 的那两行上再多写一处整份读；同一个文件里去掉一处注释、又在别处加一处。
  - 工作流文件里拿掉一步，`typecheck`、`lint`、`test` 这几条脚本被改。
  - 守卫测试里的断言被改松。
- **会多报的**：被豁免的代码从一个文件搬到另一个文件（不是整个文件改名），名单里跟着换的那一条、跟着搬的 `perf-allow` 注释都会报成新增；名单的写法从数组改成 `new Set([…])` 会报多了 `new`、`Set`。都要放行一次。
- **留意**：`packages/`、`apps/` 的 TypeScript 里另有 18 处 `biome-ignore`、86 处 `@ts-expect-error`、3 处 `eslint-disable`，是给 lint 和类型检查开的例外。这次没有管，也没有逐处看过它们是不是该留。

### 📁 Files Modified

- `scripts/check-guard-data.mjs`
- `scripts/test/guard-data-check.test.mjs`
- `scripts/check-path-containment.mjs`
- `scripts/check-core-event-writes.mjs`
- `scripts/check-service-access.mjs`
- `scripts/check-transitional-names.mjs`
- `scripts/check-hot-path-reads.mjs`
- `docs/CICD.md`
- `docs/REPO_COLLAB_GUIDE.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `CONTRIBUTING.md`
- `.github/PULL_REQUEST_TEMPLATE.md`
