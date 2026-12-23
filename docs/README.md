# 文档导航

本目录是仓库知识的正式来源，也是唯一的总导航。先按任务选择入口，再进入具体专题；现行规则、执行过程和历史记录分开阅读。

| 任务 | 入口 |
|---|---|
| 仓库协作与维护 | [协作约定](REPO_COLLAB_GUIDE.md)（含编码行为纪律）、[编码规范](coding-standards/README.md)、[执行计划约定](PLANS_GUIDE.md)、[编排执行模式](ORCHESTRATION_GUIDE.md)、[history 约定](HISTORY_GUIDE.md) |
| 性能与内存 | [性能与内存约定](coding-standards/perf-memory-conventions.md)、[性能待办](exec-plans/perf-backlog.md)、[内存采样工具](tools/heap-monitor/README.md) |
| 理解当前架构 | [架构总览](ARCHITECTURE.md)、[v2 总体架构](design-docs/agent-plugin-runtime/agent-target-overall-architecture.md)、[packages 地图](../packages/README.md) |
| 做前端 | [前端规范入口](design-docs/frontend/README.md)：先读[新功能开发清单](design-docs/frontend/front-新功能开发清单.md)，再读[视觉 token](design-docs/frontend/front-视觉token规范.md)、[文案与状态表达](design-docs/frontend/front-文案与状态表达规范.md)、[组件与交互模式](design-docs/frontend/front-组件与交互模式规范.md)；验收见[前端验证](FRONTEND_VERIFICATION.md) |
| 查后端设计与契约 | [设计索引](design-docs/index.md) |
| 继续已有工作 | [执行计划](exec-plans/README.md)、[等用户亲手做的事](todo.md)、[技术债](exec-plans/tech-debt-tracker.md)、[性能待办](exec-plans/perf-backlog.md)、[夜间模式执行记录](exec-runs/README.md) |
| 查验证、稳定性与安全 | [Agent 测试](design-docs/agent-plugin-runtime/agent-testing.md)、[稳定性](RELIABILITY.md)、[安全](SECURITY.md)、[CI/CD 与供应链](CICD.md) |
| 查变更与学习 | [学习文档索引](learnings/README.md)、[发布记录](releases/README.md)、[路线图](roadmap.md)、`histories/`（决策时间线） |
| 查外部研究或诊断工具 | [参考资料](references/README.md)、[Session Viewer](tools/session-viewer/README.md)、[内存采样工具](tools/heap-monitor/README.md) |

## 各目录放什么

- `design-docs/`：现行规则与设计，只写当前事实，不写日期、确认记录和实施流水。
- [执行计划](exec-plans/README.md)只登记还有下一步的计划。按[计划指南](PLANS_GUIDE.md)收尾，旧计划可查 Git 历史。
- [执行记录](exec-runs/README.md)存放夜间过程和摘要，也可存计划需要入库的重构统计。夜间执行要等人看过摘要再收尾。
- `histories/`：决策时间线，按时间保留原样；里面的旧路径只代表当时，不作为当前依据。
- `learnings/`：只收「下次还会踩、读代码看不出来」的教训，写法见 [WRITING_GUIDE](learnings/WRITING_GUIDE.md)。

## 维护规则

- 当前实现以源码和公开契约为准；文档注明部分实施时，不能把目标当作已交付事实。
- 代码或流程变更让文档过期时，在同一轮里改掉；失效文档删除，需要时查 git 历史。
- 多智能体协作、Space 和 Agent 名册见[多智能体协作设计](design-docs/多智能体协作/README.md)。
- `todo.md` 只放等用户亲手做的事（真机验收、要拍板的决定、要用户账号的发布）；做完一项删一行，不在那里重复写功能状态。
- [路线图](roadmap.md)供官网开发计划页使用，与[首页方向](../apps/site/src/lib/home-features.ts)和官网文档一起维护。查具体交付范围时，macOS 15.2 及以上的单窗口操作见[操控电脑](design-docs/tool-system/agent-computer-use.md)。[服务器开发部署](design-docs/agent-plugin-runtime/agent-seed-deploy-and-remote-model.md)、[安装脚本](design-docs/agent-plugin-runtime/agent-host-guide.md)和[公开发布待办](todo.md)分别说明源码部署、安装条件与发布进度。
- 链接用相对路径，不链接 gitignored 或 `tmp/` 下的文件；`pnpm check:docs` 校验必需文件、现行文档的事实口径（退役 API、旧包名、旧事件名、`schema 9`、`billingMode`、个人绝对路径等）、反引号里 `packages/`、`apps/`、`scripts/`、`docs/` 路径是否存在（现行文档与 learnings；标注「历史」「已删除」的行除外）、`docs/` 顶层与 design-docs / exec-plans / exec-runs / learnings / coding-standards 的链接，以及 learnings 索引的计数与覆盖；`docs/histories/` 不检查。
