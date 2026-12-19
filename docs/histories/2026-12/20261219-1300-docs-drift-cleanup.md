## [2026-12-19 13:00] | Task: 清理 docs，让文档和现在的功能对上

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机。跑了文档检查和官网的测试、类型检查、构建；桌面端和各包的依赖没装`

### 📥 User Query

> 我们要一起清理一下 docs 文件夹，最近更新了很多功能，这个 docs 我都没有时间整理，该清理的清理，该合并的合并，该补充的补充，防止这个 docs 和真实的功能漂移。

### 🛠 Changes Overview

**Scope:** `docs/`、根目录 `.env.example`、`packages/settings/settings/README.md`、官网 `apps/site`（首页方向状态、两篇文档、`DESIGN.md`、`SCREENSHOTS.md`）。代码只改了注释（6 个文件），没有改行为。

分两轮做。第一轮之后用户定了五件事：服务边界和 Windows 的计划现在删、原型全删、路线图按已合入的功能更新、三份旧计划降级为技术债、「主进程」的说法在这个 PR 里逐份核对。下面写的是两轮合起来的结果。

**Key Actions:**

- **清空 `docs/exec-plans/active/` 和 `docs/exec-runs/`**：19 份计划、9 份执行记录（删除前的最后一个提交是 `d7be2aaf`，取回用 `git show d7be2aaf:<路径>`）。16 份做完的：

  | 计划 | 去向 |
  |---|---|
  | `20261113-ci-speedup-round2`（连执行记录） | 已随 #92 合入，history 是 `2026-11/20261114-0215-ci-speedup-round2.md`。三篇 learnings 的关联行改成只指向 history。 |
  | `20261110-codebase-review-fixes`（连执行记录） | 七个 PR 已合入（#83、#84、#85、#94、#95、#100、#101）。没做的格式化 PR 和看到没处理的事登记在技术债「代码库审查修复遗留」。 |
  | `20261109-shared-contract-split`（连执行记录） | P1 已随 #75 合入。P2、P3 没评估，登记在技术债同一节。 |
  | `20261007-desktop-settings-write-consistency` | 它要修的三条写入路径（旧 `update` 接口、`process.env` 回写、主进程里的 `secrets.json`）在服务边界（#153）之后都不存在了，技术债里「Desktop settings 遗留」一节一起删掉。 |
  | `20261201-harness-self-improve-v2` | 已随 #130 合入，history 是 `2026-12/20261202-0800-harness-self-improve-v2.md`。 |
  | `20261202-harness-self-improve-v3` | 已随 #135、#136 合入。用户亲手验收的步骤原来就在 `docs/todo.md`，保留。 |
  | `20261201-core-agent-seed-and-hand` | 已随 #132 合入，history 是 `2026-12/20261202-0600-core-agent-seed-and-hand.md`。只剩 npm 发布，在 `docs/todo.md`。 |
  | `20261202-mobile-web-client`（连执行记录） | 已随 #133 合入，history 是 `2026-12/20261203-0120-mobile-web-client.md`。iPhone 真机验收在 `docs/todo.md`。 |
  | `20261204-weekly-acceptance` | 验收做完，修复已在 `main`。留给用户亲手做的四件事搬进 `docs/todo.md`「2026-12-04 整体验收留给用户的」。 |
  | `20261207-external-engine-agent` | 已随 #148 合入，history 是 `2026-12/20261207-1144-external-engine-agent.md`。朗读和双机流程搬进 `docs/todo.md`。 |
  | `20261210-server-agent-space` | 已合入，history 是 `2026-12/20261212-0736-server-agent-space.md`。 |
  | `20261212-service-boundary-p0-verify` | 验证做完，结论已经用在 V1 的设计里。 |
  | `20261212-service-boundary-v1`（连执行记录） | 已随 #153 合入，history 是 `2026-12/20261212-1750-service-boundary-v1.md`。要用户拍板的一条搬进 `docs/todo.md`。 |
  | `20261212-service-boundary-v2`（连执行记录） | 已随 #153 合入，history 是 `2026-12/20261212-2333-service-boundary-v2.md`。要用户拍板的四条搬进 `docs/todo.md`。 |
  | `20261212-service-boundary-v3`（连执行记录） | 已随 #153 合入，history 是 `2026-12/20261213-0026-service-boundary-v3.md`。执行摘要里「真实验收」一节别处没有记：非必改的问题搬进技术债新的一节「服务边界 V1–V3 遗留」，编排者定了等用户确认的六条和 V3 的四条搬进 `docs/todo.md`，没覆盖的范围搬进技术债「没有实机验证记录的功能」。 |
  | `20261214-windows-v020`（连执行记录） | 已随 #158 合入，history 是 `2026-12/20261214-2208-windows-compatibility.md`。`v0.2.0-rc.1` 已发为候选版；发正式版和把「CI 汇总」设成必需检查两件事在 `docs/todo.md`。 |

  降级成技术债的 3 份（都登记在技术债「Desktop 前端组件遗留」）：

  | 计划 | 去向 |
  |---|---|
  | `20261110-app-assembly-split` | `App.tsx` 装配层拆分没做完，登记一行。 |
  | `20260926-frontend-ui-components-foundation` | 基础组件还缺 Switch、Textarea，登记一行。 |
  | `20260928-composer-mentions-annotations`（连执行记录） | Composer `@` 文件引用没做、回复批注的实机边界没验，各登记一行。 |

- **计划索引** `docs/exec-plans/README.md`：「当前进行中」是空表，下面写明这次删了哪些、去哪里找。`active/` 用 `.gitkeep` 留着目录（文档检查要求它存在）。
- **`docs/todo.md`** 加了导语，把各计划和执行记录里「等用户亲手做」的事集中过来：v0.2.0 正式版、服务边界要拍板的事、外部引擎与服务器 Agent、整体验收留下的四件。删掉已经定了的 D8。
- **技术债表**：行数按 2026-12-19 的代码更新；删掉已经不存在的路径对应的行；`encodeClaudeProjectPath`、`usage-format.ts` 这类过期名字改成现在的；新增「文档遗留」一节。
- **设计文档状态**：自进化 V2、种子 Agent、Space 概念决策、服务边界 V1-01 到 V1-05、Windows shell、执行安全总览里写着「草稿」「未实现」「没有立项」但已经交付的，都改成现在的事实。`docs/design-docs/index.md` 和三个目录的 README 跟着改。
- **合并后删除**：自进化 `V1-05`（和 V1-03 重复，它独有的「不做」清单并入 V1-03 第 2.10 节）、`04-会话内自进化与Actor扩展边界.md`（自己写着已被取代）。
- **删掉全部 28 份 HTML 原型、`docs/design-docs/site-updates-blog/` 和 `docs/design-docs/site-v6/`**：前端 15 份、多智能体协作 13 份。规范里原来写「以 demo 为准」的地方改成指向已实现的界面（组件目录和 `?mock=<场景>`），设计稿里定下、规范正文已经写了的决定不动。`多智能体协作/assets/demo/` 的头像素材规范还在用，留着。官网六个候选方向都没采纳，结论在 `apps/site/DESIGN.md` 和 `docs/histories/2026-11/20261110-0055-site-home-polish.md`。
- **凭据这一簇按代码重写**：`docs/SECURITY.md`「密钥与环境变量管理」一节和后面几节里说主进程持有 Key、`safeStorage`、`ModelRuntimeService`、`settings/env.ts`、`session:read-artifact`、`main/workspace-access.ts` 的地方；`docs/RELIABILITY.md` 两处；多供应商文档的「敏感值」；网页工具、图片生成、图片检查、种子 Agent、Host 指南里的凭据来源；`secrets.json` 前缀列表补上 `evaluation`。
- **`.env.example`** 只留现在有代码读的变量，写明它不会被自动加载、Key 不从环境变量读。
- **`docs/README.md`** 导航加 `todo.md`，维护规则里过期的一条换成两条现在的。
- **路线图和官网**：`docs/roadmap.md` 新增 9 条已完成（Harness 自进化 V2、V3、V4，多 Actor 协作运行时，外部引擎 Agent，服务器上的 Agent 及进 Space，手机端，Windows 候选版），日期取合入或 history 的日期。未完成留 `Agent 记忆模块`、`Agent 评估模块`、`Computer Use`。原来的「手机端与云端任务协同」没有单独的条目了，按已由手机端和服务器上的 Agent 交付处理。官网首页三个方向都标「已上线」（`apps/site/src/lib/home-features.ts`、`HarnessBlock.astro`、`index.astro`），`what-is-actspace.md` 和 `harness-tools.md` 的说法跟着改。首页 Space 的截图还是 2026-10 的前端演示，角标改成「早期界面 · 示例数据」，待重拍登记在 `apps/site/SCREENSHOTS.md` 和技术债。
- **逐条核对「主进程」**：按 `主进程`、`main 进程`、`Electron main`、`main-only`、`Desktop main` 搜出现行文档 212 处命中（69 份），对照 `packages/util/shared/src/desktop-bridge/routes.ts`（每个桥接口归主进程还是服务）和 `apps/desktop/src/main/` 现有文件逐条看。改了 40 多份，主要是：
  - 新建会话和分叉、默认权限、worktree 准备、投影窗口、空闲会话释放：主进程 → 服务。
  - 实时底稿 `LiveOutputBuffer` 在服务里，主进程经 `sessions.observe` 和 `sessions.output` 读；文字增量合并仍在主进程（`remote-hosts/observations.ts`，33ms）。
  - 统计的 SQLite Worker、上下文历史、Harness 统计：在服务的 `stats-read-model` 插件里。Review 的 git Worker 在服务的 workspace 插件里。
  - 模型目录、代理校验、图片生成和朗读的 Key、订阅密钥：都在服务里。
  - Space、名册、订阅、Harness 自进化的接口：现在是 Host 协议的同名方法，主进程只转发。[Space 接口与界面清单](../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md)第 1 节原来写「不给 Host 协议加方法」，改了。
  - 「立即重启」重启的是本机服务（`host.restart`），窗口不关；Harness 没起来时读自写插件包的是服务。
  - [preload bridge 规范](../../design-docs/frontend/front-preload-bridge与mock规范.md)补上路由表和「业务逻辑写在服务里」这一步。
  - [部署后直接可连](../../design-docs/agent-plugin-runtime/agent-seed-deploy-and-remote-model.md)第 5 节整节重写：`host.setModel`、`capabilities.setModel`、写完重启、`~/.actspace/env` 都已删除，现在是 `modelConnections.applyRemote` 写模型连接，立刻生效。种子 Agent 文档、`actspace-host.service.example`、`docs/todo.md` 里的 `~/.actspace/env` 一并改掉。
  - `docs/design-docs/架构优化/` 是「改前 / 改后」的写法，看过没有改。资源监控、窗口安全、本地更新、外链打开这些确实还在主进程，没有改。
- **核对时发现的三个不是文档的问题**，没有改代码，登记在技术债「服务边界 V1–V3 遗留」：内存采样工具录不到服务进程（`docs/tools/heap-monitor/README.md` 和性能待办已写明）；配对进度的文案还在说钥匙串；服务器换模型的界面还留着「重启服务」「重新连接」两步。
- **代码注释**：`packages/util/shared/src/settings.ts` 两处还写着已经没有代码读的环境变量；`RestartAppButton.tsx` 还说重启由主进程退出再启动；`mock/` 下三份 fixture 和 `AddServerPanel.tsx` 的注释指着已删的原型。只改注释。

### 🧠 Design Intent (Why)

仓库的规则是计划做完就删、设计文档只写现在的事实、原型定了方向就删。12 月合入的功能多，这三条都欠了账：索引里「未开始」的计划其实已经合入，设计文档写着「草稿」，安全文档还在讲已经搬走的主进程凭据存储。读文档的人和 Agent 会照着过期的说法去找不存在的代码。

删之前先看有没有别处还靠它：被规范声明为视觉基准的原型、写着「等用户验收后删」的原型、被执行记录链接的计划都留着，交给用户决定。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 跑过的检查：`pnpm check:docs`、`pnpm check:repo`；官网 `pnpm --filter @actspace/site test`（38 项通过）、`typecheck`、`build`。桌面端和各包没装依赖，没跑它们的测试和类型检查；改到的代码只有注释。包 README 的类别检查因为 runtime 没构建被跳过。
  - 文档里新写的话都是读代码核的，没有把应用跑起来验证。例如「服务器换模型不再重启」依据是 `packages/connections/connections/src/model-sources.ts` 和 `packages/util/shared/contract-tests/host-protocol.types.ts`，没有连真实服务器试。
  - 官网首页改了文案和状态胶囊，只确认了构建通过，没有打开页面看。
  - `docs/SECURITY.md` 里没重写的条目（模型目录边界、服务商级代理、运行时快照、CSP、沙箱各条）没有逐条对代码。
  - `ABB_SOCKET`、`ABB_SUPPORT_DIR` 只确认了有代码引用，没看具体用法。
- **遗留**：
  - 路线图各条的状态和日期是按合入记录定的，要用户在 PR 里过一遍。尤其是「手机端与云端任务协同」按已交付处理、三个方向都标「已上线」这两点。
  - 官网把成员叫「Actor」，产品里用的是「Agent」「协调 Agent」「Worker Agent」；官网没有 Space、Harness 自进化页、手机端的使用文档；首页 Space 截图待重拍。登记在技术债「文档遗留」。
  - 「主进程」的核对是按关键词搜的。不带这几个词、但讲的是已经搬走的实现的段落没有覆盖，登记在技术债「文档遗留」。
  - 服务边界真实验收的非必改问题搬进技术债时没有逐条复查现在还在不在。
  - Harness 自进化第三版和 2026-12-04 整体验收当时没有写自己的 history，这里只记了去向。
  - `mock/context-panel-fixture.ts`、`mock/docs-fixture.ts` 里提到的原型在这次之前就已经不存在，没有动。
  - 「补充」只做到了状态、凭据、进程归属和路线图，没有为近期功能新写设计文档。抽查了 2026-12-14 之后几份 history 对应的功能（Windows、自进化第四版、评估环境设置、合并后自动发布、模型目录同步），都有设计文档或规范；更早的没有逐项查。

### 📁 Files Modified

- `docs/exec-plans/README.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/exec-plans/perf-backlog.md`、`docs/todo.md`、`docs/README.md`、`docs/roadmap.md`
- `docs/exec-plans/active/`（删 19 份，留 `.gitkeep`）、`docs/exec-runs/`（删 9 份）
- `docs/SECURITY.md`、`docs/RELIABILITY.md`、`docs/FRONTEND_VERIFICATION.md`、`docs/tools/heap-monitor/README.md`、`.env.example`
- `docs/design-docs/index.md`、`core-data-storage-design.md`、`core-review-change-sources.md`
- `docs/design-docs/自进化的方案设计/`（README、V1-03、V1-04、V2-01、V2-03、11；删 V1-05、04）
- `docs/design-docs/多智能体协作/`（README、概念决策、V1-01、V1-02、V1-06、V1-07、外部引擎 Agent、服务器 Agent、界面规范、接口与界面清单、工作台设计、成员权限与审批托盘、消息流收敛、库、统计；删 13 份 demo）
- `docs/design-docs/frontend/`（README、新功能开发清单、preload bridge、会话状态与数据流、设置页、左侧会话栏、轨迹视图、工作台布局、文档面板、两份 Markdown 规范、Context 面板、统计页、子 Agent 与后台任务、worktree、Web / PWA、组件与交互模式、Composer 文件引用；删 15 份 demo）
- `docs/design-docs/架构优化/`（03、V1-01 到 V1-05，第一轮改的状态行）
- `docs/design-docs/agent-plugin-runtime/`（README、种子 Agent、部署后直接可连、Host 指南、实时流、Runtime Projection、请求记录、surface、总体架构、任务生命周期、英语学习、`actspace-host.service.example`）
- `docs/design-docs/agent-runtime/agent-progressive-session-loading.md`、`browser/agent-browser-use-index.md`、`collaboration/side-chat-design.md`
- `docs/design-docs/execution-safety/`（README、工具权限模型）
- `docs/design-docs/model-context/`（多供应商、模型目录与用量费用、token 用量与上下文状态）
- `docs/design-docs/tool-system/`（网页工具、图片生成、图片检查）
- `docs/design-docs/site-updates-blog/`、`docs/design-docs/site-v6/`（删）
- `docs/learnings/2026-11/`（三篇的关联行）
- `packages/settings/settings/README.md`
- `apps/site/`：`src/lib/home-features.ts`、`src/pages/index.astro`、`src/components/home/HarnessBlock.astro`、`src/content/docs/what-is-actspace.md`、`src/content/docs/harness-tools.md`、`DESIGN.md`、`SCREENSHOTS.md`
- 只改注释：`packages/util/shared/src/settings.ts`、`apps/desktop/src/renderer/components/extensions/RestartAppButton.tsx`、`apps/desktop/src/renderer/components/settings/hosts/AddServerPanel.tsx`、`apps/desktop/src/renderer/mock/` 下 `usage-stats-fixture.ts`、`harness-stats-fixture.ts`、`space-fixture.ts`
