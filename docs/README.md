# 文档导航

本目录是仓库知识的正式来源，也是唯一的总导航。先按任务选择入口，再进入具体专题；现行规则、执行过程和历史记录分开阅读。

| 任务 | 入口 |
|---|---|
| 仓库协作与维护 | [协作约定](REPO_COLLAB_GUIDE.md)（含编码行为纪律）、[编码规范](coding-standards/README.md)、[执行计划约定](PLANS_GUIDE.md)、[编排执行模式](ORCHESTRATION_GUIDE.md)、[history 约定](HISTORY_GUIDE.md) |
| 性能与内存 | [性能与内存约定](coding-standards/perf-memory-conventions.md)、[性能待办](exec-plans/perf-backlog.md)、[内存采样工具](tools/heap-monitor/README.md) |
| 理解当前架构 | [架构总览](ARCHITECTURE.md)、[v2 总体架构](design-docs/agent-plugin-runtime/agent-target-overall-architecture.md)、[packages 地图](../packages/README.md) |
| 做前端 | [前端规范入口](design-docs/frontend/README.md)：先读[新功能开发清单](design-docs/frontend/front-新功能开发清单.md)，再读[视觉 token](design-docs/frontend/front-视觉token规范.md)、[文案与状态表达](design-docs/frontend/front-文案与状态表达规范.md)、[组件与交互模式](design-docs/frontend/front-组件与交互模式规范.md)；验收见[前端验证](FRONTEND_VERIFICATION.md) |
| 修改或验收 Computer Use（操控电脑） | [用户指南](../apps/site/src/content/docs/computer-use.md)、[专项验收规范](COMPUTER_USE_VERIFICATION.md)（两轮必跑测试、测试窗口和证据）、[单窗口操控设计](design-docs/tool-system/agent-computer-use.md) |
| 查后端设计与契约 | [设计索引](design-docs/index.md) |
| 继续已有工作 | [执行计划](exec-plans/README.md)、[等用户亲手做的事](todo.md)、[技术债](exec-plans/tech-debt-tracker.md)、[性能待办](exec-plans/perf-backlog.md)、[夜间模式执行记录](exec-runs/README.md) |
| 查验证、稳定性与安全 | [Agent 测试](design-docs/agent-plugin-runtime/agent-testing.md)、[稳定性](RELIABILITY.md)、[安全](SECURITY.md)、[CI/CD 与供应链](CICD.md) |
| 查变更与学习 | [学习文档索引](learnings/README.md)、[发布记录](releases/README.md)、`histories/`（决策时间线） |
| 查外部研究或诊断工具 | [参考资料](references/README.md)、[Session Viewer](tools/session-viewer/README.md)、[内存采样工具](tools/heap-monitor/README.md) |
| 官网与路线图 | [路线图](roadmap.md)供官网开发计划页使用，和[官网内容来源](../apps/site/CONTENT_SOURCES.md)一起维护 |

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
- 链接用相对路径，不链接 gitignored 或 `tmp/` 下的文件。`pnpm check:docs` 校验必需文件、现行文档的事实口径、反引号里的仓库路径和文档之间的链接；`docs/histories/` 不检查。
