# 执行计划

这个目录保存需要跨多轮推进、具有明确依赖的执行计划。`active/` 只反映当前仍可继续执行的工作；计划完成就删除，仓库里不保留已完成计划的归档。

## 目录

- `active/`：仍有明确下一步、责任边界和验证方式的计划。
- `templates/`：新计划模板。
- `tech-debt-tracker.md`：暂不立项、但需要持续跟踪的技术债。
- `perf-backlog.md`：性能与内存优化任务总表，实机采样发现的热点先登记在这里。

具体维护规则见 `docs/PLANS_GUIDE.md`。

## 当前进行中

| 计划 | 当前状态与下一步 |
|---|---|
| [官网首页 V7](active/20261219-site-home-v7.md) | 2026-12-19 三个候选和对比页已做好，在官网 `/preview/` 下；开发计划里自进化 V2、Agent 与 Space 已按用户确认改成已完成。下一步：用户看过实际效果后选一版和一句话，再把它搬到 `/` 并删除其余候选。 |
| [Windows 正式支持与 v0.2.0](active/20261214-windows-v020/README.md) | 2026-12-17 修复 `57f15b07` 的完整 Windows ZIP、两种 Linux 评测 CLI、原生、桌面、持续负载和全仓回归均通过。进入 PR 评审阶段，三端 CI 以远端检查为准。待用户阅读[执行摘要](../exec-runs/20261214-windows-v020/execution-summary.md)后收尾。 |
| [服务边界 P0 验证](active/20261212-service-boundary-p0-verify.md) | 2026-12-12 P0 已完成。启动选内置 Node，转发区分入口和来源。双服务恢复有未覆盖项，Developer ID 加固包待用户确认。 |
| [服务边界 V1 服务独立](active/20261212-service-boundary-v1/README.md) | 2026-12-12 夜间执行。契约第二轮 `7aeaff9f`，服务端 `5b88ed5c`。B、C、D 独立复验中，E 尚未切换桌面主进程。 |
| [服务边界 V2 服务之间的往来](active/20261212-service-boundary-v2/README.md) | 2026-12-12 草案，编排模式。等 V1 通过。先派 A 做连接和调用，再并行派 B 做成员、C 改四处界面。 |
| [服务边界 V3 手](active/20261212-service-boundary-v3.md) | 2026-12-12 草案，编排模式。等 V1 通过。按 P0 结果复验判断编号，与 V2 后端错开写入。 |
| [服务器上的 Agent 进 Space](active/20261210-server-agent-space/README.md) | 2026-12-10 立项，编排模式：批 1 A 契约（Codex）→ 批 2 B 服务器侧、C 电脑侧 Space、D 远程运行器和接线（Opus）、E 界面（Sonnet）并行 → 批 3 F 验收和收尾（Sonnet，EV2 真机）。批 1 A 已完成，批 2 进行中。下一步：C 完成后核对 C、D 的接口。 |
| [外部引擎 Agent：Claude Code 与 Codex](active/20261207-external-engine-agent/README.md) | 2026-12-07 立项，编排模式：批 0 骨架（Sonnet）→ 批 1 A 名册、B 驱动、C 本机入口和命令（三个 Codex）→ 批 2 D 运行器、F 界面（Opus）→ 批 3 文档和 Electron 实机验收。下一步：批 0。 |
| [本周功能整体验收](active/20261204-weekly-acceptance/README.md) | 2026-12-04 夜立项：以 Space V1 为主线，Codex 分包验收本周合入的功能（Space、自进化 V2/V3、自写插件、种子 Agent、手机端、稳定性），发现问题就修，一个 bug 一个 commit。下一步：跑包 0 基线，桌面道、服务器道并行。 |
| [Harness 自我改进第三版：上下文自进化](active/20261202-harness-self-improve-v3/README.md) | 2026-12-02 立项，编排模式（Opus、Codex GPT-6.1 sol、Sonnet 混用）。4 批全部做完，命令行、Docker 回放和开发版 Electron 验收通过（只差真实回放的桌面端复看）。下一步：用户周六按 `docs/todo.md` 亲手验收，之后写 history、删本计划。 |
| [手机端（V2）](active/20261202-mobile-web-client/README.md) | 2026-12-02 立项，编排模式：A 服务器端和部署脚本（Codex high）、B 网页连接与数据层（Codex xhigh）并行，C 网页界面（Opus）在后，D 验收（Sonnet，EV2 真机）。下一步：用户确认计划后派第一批 A、B。 |
| [种子 Agent 与「手」（V1）](active/20261201-core-agent-seed-and-hand/README.md) | 2026-12-01 立项，编排模式，未开始。A 服务器端、B Linux 沙箱并行，C 桌面端、D 安装发布在后，最后在 Docker 里验收。下一步：派第一批 A（Opus）和 B（Codex）。 |
| [Harness 自我改进第二版：Harness 工程师、评估、自进化页](active/20261201-harness-self-improve-v2/README.md) | 2026-12-01 立项，编排模式（Opus、Codex GPT-6.1 sol、Sonnet 混用），9 个包分 4 批。下一步：用户确认后开始批 0（P4d 删除旧评估路径 → P0 契约）。 |
| [代码库审查修复：工具结果体积上限、CI 门禁与中低优先级修复](active/20261110-codebase-review-fixes.md) | 2026-11-10 立项并开始执行（夜间模式）。8 个按顺序合并的 PR：CI 门禁、工具结果体积上限、修复合集、Loop 请求路径、路径安全模块、类型安全、命名、格式化；进度见计划的「进度记录」。 |
| [App 装配层拆分](active/20261110-app-assembly-split.md) | 2026-11-10 立项，未开始。`App.tsx` 1670 行按 8 个职责拆成 `use-*` hook，App 只留装配（目标 ≤ 300 行），Context 字段与 `WorkbenchLayout` prop 不变。下一步：M1 侧边对话 + evict。 |
| [`@actspace/shared` 契约分层](active/20261109-shared-contract-split.md) | P1 已合入（#75）：`ipc.ts` / `session.ts` 按主题拆成 `src/ipc/`、`src/session/`，`check:packages` 新增「后端包不得引用桌面 IPC 契约」规则；对外 API 不变。下一步：评估 P2（子入口与引用迁移）和 P3（按归属拆包）做不做；当初要等的 #66 / #67 / #68 已合入，评估还没开始。 |
| [CI 提速第二轮：去掉重复工作、测试再分片、路径过滤与缓存收敛](active/20261113-ci-speedup-round2.md) | 实现已完成（#92，夜间模式）：测试和检查一条没少，PR 上 `ci.yml` 整次运行 185 s → 107–142 s。下一步：合并后按[执行摘要](../exec-runs/20261113-ci-speedup-round2/execution-summary.md)的「人工验证指引」看 `main` 上的 `构建`、只改文档的 PR 和 push；看过之后删除本计划和执行记录。 |
| [Desktop settings 写入一致性修复](active/20261007-desktop-settings-write-consistency.md) | 待拍板：2026-10-07 立项（来源：Desktop 前端重构 17 的特征测试），D1–D4 一直未决定；再不推进就降级回 [技术债](tech-debt-tracker.md)。 |
| [Composer 文件引用与回复批注](active/20260928-composer-mentions-annotations/README.md) | P0、PA、PA2 已实施；PA2 真实 Electron 主要流程通过，边界项见实机逐项记录；PB（编辑器内 `@` 文件引用）待实施。 |
| [前端基础组件](active/20260926-frontend-ui-components-foundation.md) | Button / IconButton / Tooltip / Menu / Popover / Dialog / Select 等已落地；只剩 Switch、Textarea、Tabs 三个基础组件及对应迁移。 |

## 已完成的计划在哪

完成的计划和它的执行记录直接删除，收尾步骤见 `docs/PLANS_GUIDE.md`「计划完成时」。做过什么、为什么这么做，查 `docs/histories/`；现在的规则，查设计文档。

要看某份旧计划的原文，从 git 历史里取：

```sh
# 列出被删掉的计划和执行记录
git log --diff-filter=D --name-only --format= -- docs/exec-plans docs/exec-runs | sort -u

# 读某一份：先找到删除它的提交，再从那个提交的父提交里读
git log --diff-filter=D --format=%H -1 -- docs/exec-plans/active/<plan>.md
git show <commit>^:docs/exec-plans/active/<plan>.md
```

2026-11-14 之前完成的计划当时归档在 `docs/exec-plans/completed/`（已删除），旧执行记录在 `docs/exec-runs/` 下，那天一并删掉了。最后一个带着它们的提交是 `d0ca51c7`，那批文件直接从它读，例如 `git show d0ca51c7:docs/exec-plans/completed/README.md` 是当时的索引。
