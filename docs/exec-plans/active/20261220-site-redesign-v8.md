# 官网改版 V8：换视觉方向

## 目标

官网换一个用户认可的视觉方向，首页重做，其余页面（文档、博客、更新日志、开发计划）跟着换；文字读起来有具体的事，不是功能陈述。

## 范围

- 包含：`apps/site/` 的样式、首页组件、`DESIGN.md`；首页和各节的文案。
- 不包含：一句话「自我改进的 Harness」、用词约定、产品界面截图的内容、文档正文的事实。

## 背景

- 相关文档：[site-v8/README.md](../../design-docs/site-v8/README.md)（候选、现行首页的问题、方向怎么来的）、`apps/site/PRODUCT.md`、`apps/site/DESIGN.md`、`.agents/skills/README.md`（用 impeccable 的约定）。
- 相关代码路径：`apps/site/src/pages/preview/`（候选页）、`apps/site/src/components/home/`、`apps/site/src/styles/`。
- 已知约束：静态站，部署在子路径下；只有中文；正文对比度不低于 4.5:1；不编造用户数、客户、评测分数。

## 风险

- 风险：用户三个都不选。缓解方式：按 impeccable 的重掷流程再出一手，黑白桌面系统那个方向已经在候选里；连续两次都不选就先问缺的是什么。
- 风险：首屏的做法延续不到长页面。缓解方式：选定后先做首页整页和一篇文档页，给用户看过再铺开。

## 工作包

| 包 | 做什么 | 能改的目录 | 依赖 | 写法 | 执行者 | 验证命令 |
|---|---|---|---|---|---|---|
| A | 三个方向的首屏候选，给用户选 | `apps/site/src/pages/preview/`、`apps/site/public/fonts/preview/` | 无 | 分工 | 主会话 | `pnpm --filter @actspace/site check && pnpm --filter @actspace/site build` |
| B | 选定方向的首页整页 | `apps/site/src/` | A 选定 | 分工 | 主会话 | 同上，加 `pnpm --filter @actspace/site test` |
| C | 其余页面跟着换，重写 `DESIGN.md`，删候选页 | `apps/site/` | B 验收 | 分工 | 主会话 | 同上，加 `pnpm lint`、`pnpm check:docs` |

## 验证方式

- 命令：见上表。
- 手工检查：1440×900、1100×800、390×844 三个宽度下无横向溢出、无控制台报错；`impeccable detect` 对改过的页面跑一遍，结果人工筛。
- 观测检查：无。

## 进度记录

- [x] 2026-12-20：装设计类 skill；写 `PRODUCT.md`；现行首页的问题清单；三个候选的首屏（包 A）。
- [ ] 用户选方向（同时选参照网站）。
- [ ] 包 B。
- [ ] 包 C。

## 决策记录

- 2026-12-20：用户同意换风格，先出 2–3 个方向的首屏。方向按 impeccable 的流程掷出来，不由 Agent 挑自己排第一的；原因是 2026-11-10 那次六个方向都是 Agent 凭口味出的，全被否了。
- 2026-12-20：候选页另开分支和 PR，不放进首页 V7 的 PR，V7 可以先合。

## 执行模式

- **交互模式**：方向要用户看着选。

## 执行文档

- 交互模式：不另写执行文档。

## 收尾

计划完成后删除本文件，不归档：没验证的范围和遗留写进 history 与 PR 描述。
