## [2026-12-19 13:15] | Task: 重写根目录 README

### 🤖 Execution Context

- **Agent ID**: `cursor-cloud-agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cloud Agent`

### 📥 User Query

> 现在的 README 要更新了。几个零碎的想法：加一节「待研究解决的方向」，写 ActSpace 遇到的困难和遗留的难题，给做大模型应用的人当研究思路；参考 microsoft/FreeHand 和 AgriciDaniel/claude-seo 的 README；说明项目一个人开发、一直在探索、变化很快、可能有破坏性变化，大变化前会打 tag，不喜欢新形态的人可以从 tag fork 出去。希望 README 足够精简，同时能表达个人的想法。

### 🛠 Changes Overview

**Scope:** 根目录 `README.md`、`README.en.md`、`docs/GETTING_STARTED.md`、`docs/README.md`、`docs/REPO_COLLAB_GUIDE.md`、`scripts/check-current-docs.mjs`

**Key Actions:**

- **定位换成现行口径**：标题下的一句话从「模型的运行空间——从 Coding Agent 开始」换成官网和产品概念稿的「会自我进化的 Agent 运行空间 · 唯变所适」；产品名统一写 ActSpace。
- **三个方向一张表**：原来的「当前设计原则」「当前能力」两节（没有写到 Space、自进化、服务器上的 Agent 和 Web 客户端）合成一张表，方向和状态取自 `docs/roadmap.md`，细节链到官网文档、更新日志和开发计划。
- **新增「变化会很快」**：一个人开发、持续探索、会打碎重构、大变化前打 tag、可以从 tag fork。
- **新增「还没有答案的问题」**：七个问题，每条写现在的做法和卡在哪，链到对应设计文档。内容取自自进化 V4 总纲与发现问题、评估 V2、种子 Agent、Space「后续需要留意的事情」和 `docs/todo.md`，没有新造结论。
- **开始使用瘦身**：正文只留下载和四行源码启动命令，下载改为指向 GitHub Releases。Windows 便携版、源码开发、命令行与检查打包的细节先收进折叠块，第二轮按用户选择挪到新文档 `docs/GETTING_STARTED.md`，README 只留一行链接，并登记到 `docs/README.md` 的导航表。
- **架构瘦身**：依赖方向图换成 `docs/ARCHITECTURE.md` 的现行版本；逐包清单（其中 `client`、`agent-service` 写在 `packages/host/` 下，已过期）删掉，改为链接架构总览和 packages 地图。
- **协作约定补一条**：破坏性大变化合入 `main` 前提醒用户打快照标签，标签不以 `v` 开头，避免触发发布流程。
- **第二轮（用户在 PR 后追加的四项）**：
  - 「变化会很快」点名 DeepSeek Harness，写进用户的个人想法：它是大家认可的形态，但只要不是未来最好的形态，也会打碎重构。
  - 新增英文版 `README.en.md`，两份 README 顶部互相链接；协作约定写明两份要同步改，`README.en.md` 加进 `scripts/check-current-docs.mjs` 的现行文档清单。
  - `docs/README.md` 里多智能体协作「当前只做前端演示」改成 Space V1 后端和界面已实现，状态以该目录 README 的表为准。

### 🧠 Design Intent (Why)

README 原来逐条列能力和包，项目每周都在变，列表很快过期，读的人也抓不到重点。现在 README 只回答四件事：这是什么、为什么会变、怎么跑起来、还有哪些问题没解决；会变的细节交给已有的单一事实来源（roadmap、更新日志、架构总览、packages 地图）。

「还没有答案的问题」借了 FreeHand README 的做法：直接说清楚自己的主张和边界。折叠块借了 claude-seo README 的做法：细节留着，但不占首屏。

README 向使用者承诺了「大变化前打 tag」，这件事如果只写在 README 里，做大改动的 Agent 不会读到，所以在协作约定里补了一条。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在 GitHub 页面上实际看渲染效果（折叠块、表格、中文锚点），合并前在 PR 的 Files 预览里看一眼。
- **遗留**：
  - 「变化会很快」提到 Codex 诞生的那篇文章，没有放链接，等用户给出原文地址后补上。
  - 「还没有答案的问题」是按设计文档整理的，哪些是用户心里真正的难点、措辞是否合适，需要用户自己过一遍。
  - README 里的四张截图和首页大图没有重拍，可能和当前界面有出入。
  - 官网文档 `apps/site/src/content/docs/what-is-actspace.md` 仍写 Actor 与 Space「目前是桌面应用里的前端演示，数据是模拟的」，与 Space V1 已实现不一致，这次没有动。
  - 英文版是人工对照翻译的，没有自动检查两份 README 是否同步。
  - GitHub 仓库的 About 描述仍是「项目还在重构阶段」，需要用户在网页上改。

### 📁 Files Modified

- `README.md`
- `README.en.md`
- `docs/GETTING_STARTED.md`
- `docs/README.md`
- `docs/REPO_COLLAB_GUIDE.md`
- `scripts/check-current-docs.mjs`
- `docs/histories/2026-12/20261219-1315-readme-refresh.md`
