## [2026-12-20 10:38] | Task: 守卫数据被放宽时 CI 失败并列出来

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> （在后续事项里选了这一项）守卫数据被放宽时 CI 失败并列出放宽了什么，你加标签后才通过。

### 🛠 Changes Overview

**Scope:** `scripts/check-guard-data.mjs`、`.github/workflows/guard-data.yml`、`scripts/test-scope.mjs`、根 `package.json`、文档。

**Key Actions:**

- **比对脚本**：`scripts/check-guard-data.mjs`（`pnpm check:guard-data`）把目标分支上的九份守卫数据和当前的逐份比，列出变松的每一处：计数基线变大或多出文件，例外名单多一条，测试清单多一条登记或开关改成手动，规模测试清单少一个入口，性能守卫清单少一条守卫或一个用例，启动预算的上限变大、允许的包变多、必须懒加载的 chunk 变少，前端首屏体积预算的上限变大；另外还有整份被删、脚本自己被改、规则不认识的字段被改。条目跟着文件改名挪位置不算，收紧和新增一份数据不算。
- **工作流**：`guard-data.yml` 的「守卫数据检查」在每个 PR 上跑，加、去标签时也跑。有放宽就失败；维护者加 `允许放宽守卫` 标签触发的那一次运行通过。
- **本地提醒**：`pnpm test:changed` 原有的那句「改了守卫的基线、清单」提醒里写上用 `pnpm check:guard-data` 看放宽了哪些。`test-scope.mjs` 里认守卫数据文件名的正则改成从新脚本导入，只留一份。
- **文档**：`docs/CICD.md` 加「守卫数据检查」一节（算放宽的改动、怎么放行、管不到什么）、工作流表里的一行、可设为必需的检查里的一项。协作约定、贡献说明、PR 模板、性能与内存约定第 8、9、10 条、测试策略的「测试要真的在跑」各补一句。技术债「守卫 / 放宽要同意」一条改成还剩什么。

### 🧠 Design Intent (Why)

这些数据记的是现在允许的例外和上限。往松的方向改一处，对应的检查就少管一处，而那项检查自己照样通过，所以 CI 一直是绿的，只有读 diff 才看得出来。原来靠约定、PR 模板里的一项和 `pnpm test:changed` 的一句提醒。

几处取舍：

- **放行只认「刚加上标签」那一次运行**，不是「PR 上有这个标签」。按后一种写法，放行之后 Agent 再推一个多放宽了一处的提交，检查还是绿的，没有人会再看。现在之后的任何一次推送、任何一次标签变动都重新判断，要放行得把标签去掉再加一次。这样不用存状态，不用调 GitHub API，工作流的令牌只要只读权限。
- **用目标分支上的脚本判断**。工作流从 `HEAD^1` 取出脚本，放到仓库外运行，所以这个脚本不 import 仓库里的其他文件。PR 里把脚本改成什么都不报，不影响对这个 PR 的判断，脚本改动本身还会被列出来。工作流文件用的是 PR 自己的那份，这一层拦不住；没有把「工作流被改」也列进去，因为 Dependabot 每周都会改里面的 action 版本，每次都要人放行。
- **单独一个工作流**。加、去标签要触发它，放进 `ci.yml` 或 `base-checks.yml` 的话，整套检查会跟着标签重跑。
- **不接进 `pnpm test`**。本地没有放行这回事，接进去的话，得到同意的放宽会在本地一直失败。
- **每次标签变动都真的跑一遍，不按标签名跳过 job**。被跳过的 job 在必需检查里算通过，给 PR 加一个不相干的标签就能把之前的失败盖掉。
- **认改名**。前端两份基线按文件计数，组件拆文件、挪目录很常见；不认改名的话每次重构都要放行。只按 git 认出的改名对应，一个文件拆成两个时多出来的那个仍然会报，清单后面附整份合计，方便看出是不是只是代码搬了位置。
- **看不懂的按放宽报**。规则不认识的字段被改、数据结构和预期不一样、JSON 解析不了，都列出来等人看，不当作没事。不认识但没动的字段不报，否则每个 PR 都要为它放行一次。

没有做的：守卫测试里的断言被改松、检查脚本里写死的例外名单、`perf-allow` 注释、从 `test:scripts` 里拿掉一项检查。这些不是数据文件的改动，判断方式各不相同，先不放进来；技术债里记了一句。

### Unverified & Leftovers（未验证与遗留）

- **在真实的 GitHub 上跑过的**：只有「没有放宽、通过」这一种。引入它的这个 PR 上，job 用了 6 秒，输出 `守卫数据没有放宽（和 HEAD^1 070cea69 比）`。
- **未验证**：「放宽了、失败」和「加标签后通过」在真实的 GitHub 上没有跑过：这个 PR 自己没有放宽，Agent 也不加标签，要等第一次真的用到。本地把工作流里那一步的 shell 原样取出来，在临时仓库里造出 PR 的 merge commit 跑过（`scripts/test/guard-data-check.test.mjs` 的最后一条），`APPROVED=true` 时通过、`false` 时失败；也在本仓库的浅克隆（`--depth 2`，和 Actions 检出的一样）里跑过。表达式和触发类型用 actionlint 检查过。
- **开 PR 之后 main 上多了一份守卫数据**：`scripts/frontend-bundle-budget.json`（前端首屏 JS 体积上限，[#181](https://github.com/WakeUp-Jin/actspace-agent/pull/181)）。文件名符合 `*-budget.json`，自动算守卫数据；没有登记规则时，`guard-data-check.test.mjs` 的「每份守卫数据都登记了规则」一条会失败，这份数据的任何改动（包括收紧）也都会被报出来。合并 main 后补了规则：`maxBytes` 变大、某个构建产物的那一段没了算放宽，`measuredBytes` 只作说明不算。两份预算的规则现在共用一个写法。所以调高首屏体积上限（`--update-budget`）也要维护者加标签放行。
- **之后 main 又把这份数据并进了启动预算**（[#195](https://github.com/WakeUp-Jin/actspace-agent/pull/195)）：`scripts/frontend-bundle-budget.json` 和它的检查脚本删掉了，`scripts/startup-budget.json` 多了 `web` 一节（Web 端首屏 JS、CSS 的上限）和 `renderer.singleCopy`（只该有一份的库，和用来数它的一段文字）。守卫数据现在是八份。和 main 合并后这条任务的规则没跟上：为已经不存在的文件登记着规则，「每份守卫数据都登记了规则」一条失败；规则不认识 `web` 和 `singleCopy`，收紧 Web 端的上限也会被报成放宽。跟着改了规则：去掉首屏体积预算那一条和只有它在用的「只作说明的数」这一种字段；渲染端和 Web 端两节用同一套字段；`singleCopy` 少了一个库算放宽，换了用来数它的文字也报出来，因为换上的那段是不是只有这个库里有，脚本判断不了，换成一段哪里都只出现一次的文字，库打进两份就数不出来了。文档里「前端首屏体积上限」的提法一并去掉。测试先改：新用例在旧规则上失败 2 条，改完 15 条都通过；在合并后的分支上和 main 比，没有放宽。
- **要维护者动手的**：在仓库里建 `允许放宽守卫` 标签；要让这个检查挡住合并，在 `main` 的 ruleset 里把「守卫数据检查」加为必需检查。
- **留意**：Agent 的 PR 用的是维护者的账号，GitHub 上分不出标签是谁加的。「Agent 不自己加这个标签」写进了协作约定，靠约定。

### 📁 Files Modified

- `scripts/check-guard-data.mjs`
- `scripts/test/guard-data-check.test.mjs`
- `.github/workflows/guard-data.yml`
- `scripts/test-scope.mjs`
- `package.json`
- `docs/CICD.md`
- `docs/REPO_COLLAB_GUIDE.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `CONTRIBUTING.md`
- `.github/PULL_REQUEST_TEMPLATE.md`
