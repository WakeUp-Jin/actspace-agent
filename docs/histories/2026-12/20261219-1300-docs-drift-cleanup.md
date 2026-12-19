## [2026-12-19 13:00] | Task: 清理 docs，让文档和现在的功能对上

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，只跑了文档检查，没有装依赖`

### 📥 User Query

> 我们要一起清理一下 docs 文件夹，最近更新了很多功能，这个 docs 我都没有时间整理，该清理的清理，该合并的合并，该补充的补充，防止这个 docs 和真实的功能漂移。

### 🛠 Changes Overview

**Scope:** `docs/`、根目录 `.env.example`、`packages/settings/settings/README.md`。没有改代码。

**Key Actions:**

- **收尾 11 份做完的计划和 4 份执行记录**（删除前的最后一个提交是 `d7be2aaf`）：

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

- **计划索引** `docs/exec-plans/README.md` 重写成现在还有下一步的 8 行。服务边界 P0、V1–V3 和 Windows v0.2.0 已合入，等用户看完执行记录再删，没有动。
- **`docs/todo.md`** 加了导语，把各计划和执行记录里「等用户亲手做」的事集中过来：v0.2.0 正式版、服务边界要拍板的事、外部引擎与服务器 Agent、整体验收留下的四件。删掉已经定了的 D8。
- **技术债表**：行数按 2026-12-19 的代码更新；删掉已经不存在的路径对应的行；`encodeClaudeProjectPath`、`usage-format.ts` 这类过期名字改成现在的；新增「文档遗留」一节。
- **设计文档状态**：自进化 V2、种子 Agent、Space 概念决策、服务边界 V1-01 到 V1-05、Windows shell、执行安全总览里写着「草稿」「未实现」「没有立项」但已经交付的，都改成现在的事实。`docs/design-docs/index.md` 和三个目录的 README 跟着改。
- **合并后删除**：自进化 `V1-05`（和 V1-03 重复，它独有的「不做」清单并入 V1-03 第 2.10 节）、`04-会话内自进化与Actor扩展边界.md`（自己写着已被取代）。
- **删掉 12 份已定方向的 HTML 原型和 `docs/design-docs/site-updates-blog/`**：多智能体协作 7 份被终版取代的、前端 5 份没有规范引用也没有待验收条件的。官网更新页的结论已经在 `apps/site/DESIGN.md`。
- **凭据这一簇按代码重写**：`docs/SECURITY.md`「密钥与环境变量管理」一节和后面几节里说主进程持有 Key、`safeStorage`、`ModelRuntimeService`、`settings/env.ts`、`session:read-artifact`、`main/workspace-access.ts` 的地方；`docs/RELIABILITY.md` 两处；多供应商文档的「敏感值」；网页工具、图片生成、图片检查、种子 Agent、Host 指南里的凭据来源；`secrets.json` 前缀列表补上 `evaluation`。
- **`.env.example`** 只留现在有代码读的变量，写明它不会被自动加载、Key 不从环境变量读。
- **`docs/README.md`** 导航加 `todo.md`，维护规则里过期的一条换成两条现在的。

### 🧠 Design Intent (Why)

仓库的规则是计划做完就删、设计文档只写现在的事实、原型定了方向就删。12 月合入的功能多，这三条都欠了账：索引里「未开始」的计划其实已经合入，设计文档写着「草稿」，安全文档还在讲已经搬走的主进程凭据存储。读文档的人和 Agent 会照着过期的说法去找不存在的代码。

删之前先看有没有别处还靠它：被规范声明为视觉基准的原型、写着「等用户验收后删」的原型、被执行记录链接的计划都留着，交给用户决定。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只跑了 `pnpm check:docs`（链接和路径存在性）。虚拟机没装依赖，包 README 的类别检查被跳过。
  - `docs/SECURITY.md` 里新写的话是对着代码核的：`packages/settings/settings/src/secrets.ts`、`packages/host/agent-host/src/node-ports/tool-host-services.ts`、`packages/host/agent-host/src/auth.ts`、`apps/cli/src/runtime-v2/environment-model.ts`、`packages/core/tool-runtime/src/registry.ts`。没有跑起来验证。
  - 该文件里没重写的条目（模型目录边界、服务商级代理、运行时快照、CSP、沙箱各条）没有逐条对代码。
  - `ABB_SOCKET`、`ABB_SUPPORT_DIR` 只确认了有代码引用，没看具体用法。
- **遗留**：
  - 服务边界合入前写的文档里「主进程持有…」的说法，只改了凭据这一簇，其余六十多份没有逐份核对，登记在技术债「文档遗留」。
  - `docs/roadmap.md` 没有跟上 12 月交付的功能。它和官网首页、官网文档、站点测试要一起改，方向状态要用户确认，这次没动，登记在技术债「文档遗留」。
  - 服务边界 P0、V1–V3 和 Windows v0.2.0 的计划与执行记录还在，等用户看完再删。
  - 留下的 10 份前端原型各有删除条件，写在 `docs/design-docs/frontend/README.md`「资产与 demo」；多智能体协作留下的 6 份是规范声明的视觉基准。
  - Harness 自进化第三版和 2026-12-04 整体验收当时没有写自己的 history，这里只记了去向。
  - `packages/util/shared/src/settings.ts` 里 `disabledTools`、`bashAlwaysAsk` 两个字段的注释还写着 `ACTSPACE_DISABLED_TOOLS`、`ACTSPACE_BASH_ALWAYS_ASK`，这两个环境变量已经没有代码读。这次不改代码，没有动。
  - 「补充」只做到了状态和凭据事实，没有为近期功能新写设计文档。抽查了 2026-12-14 之后几份 history 对应的功能（Windows、自进化第四版、评估环境设置、合并后自动发布、模型目录同步），都有设计文档或规范；更早的没有逐项查。

### 📁 Files Modified

- `docs/exec-plans/README.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/todo.md`、`docs/README.md`
- `docs/exec-plans/active/`（删 11 份）、`docs/exec-runs/`（删 4 份）
- `docs/SECURITY.md`、`docs/RELIABILITY.md`、`.env.example`
- `docs/design-docs/index.md`
- `docs/design-docs/自进化的方案设计/`（README、V1-03、V2-01、V2-03；删 V1-05、04）
- `docs/design-docs/多智能体协作/`（README、概念决策、界面规范、终版 demo；删 7 份 demo）
- `docs/design-docs/frontend/`（README、三份规范、一份 demo；删 5 份 demo）
- `docs/design-docs/架构优化/`（03、V1-01 到 V1-05）
- `docs/design-docs/agent-plugin-runtime/`（README、种子 Agent、Host 指南）
- `docs/design-docs/execution-safety/README.md`
- `docs/design-docs/model-context/agent-multi-provider-llm.md`
- `docs/design-docs/tool-system/`（网页工具、图片生成、图片检查）
- `docs/design-docs/site-updates-blog/`（删）
- `docs/learnings/2026-11/`（三篇的关联行）
- `packages/settings/settings/README.md`
