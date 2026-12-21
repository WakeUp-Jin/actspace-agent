## [2026-12-20 02:10] | Task: 给官网改版装设计类 skill

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 我本地运行了这个官网，写的很一般，我不是很喜欢，但是信息是全面的。你先找找看看有没有什么前端的官网 skill 可以帮助你，我对于前端了解的不多，如果你找到了，我可以看看，如果有效我们可以安装这些 skill。我想要官网变得更好。
>
> 看过调研结果后：五项都装（Impeccable、Humanizer-zh、更新 frontend-design、web-design-guidelines、Emil Kowalski 的动效 skill）。

### 🛠 Changes Overview

- `frontend-design` 从 2026-05 的版本更新到上游最新版（内容多了一倍，新增了对「AI 生成页面常见长相」的点名）。
- 新装 `impeccable`（4.13.16）、`humanizer-zh`、`web-design-guidelines`，以及 Emil Kowalski 仓库 23 个 skill 里和网页动效有关的 5 个：`emil-design-eng`、`animate`、`review-animations`、`find-animation-opportunities`、`animation-performance`。Swift、Expo、手势、选组件库那些没有装。
- 新增 `.agents/skills/README.md`：每个 skill 什么时候用，以及用 impeccable 时的约定（不装钩子、关匿名统计、单会话评审）。
- `.gitattributes` 给 `impeccable.cmd` 加了 `-text`，保留上游的 CRLF，内容才和锁文件里的哈希一致。

### 🧠 Design Intent (Why)

调研时把 Impeccable 放在仓库外对现行首页试跑过：渲染页上报了 28 条，真问题是灰色说明文字对比度 3.2:1（全页 46 处）和「图标方块 + 标题 + 一句话」的等大卡片 12 张，其余有误报。它面向「改进已有页面」，所以选它当主流程。

没装的：Taste Skill（面向从零生成、只支持英语和德语、规则禁用紫色和衬线标题、122MB、带 Stop 钩子）；copy-taste、marketingskills（检查规则只认英文）。

### Unverified & Leftovers（未验证与遗留）

- `npx skills` 1.11 把 `skills-lock.json` 升到了 version 2。没动过的 `llm-agent-dev` 和 `ui-ux-pro-max` 在新格式里 `computedHash` 是空的，`skills list` 把 `llm-agent-dev` 标成 modified；这是工具迁移的结果，没有手改。下次更新这两个 skill 时会补上。
- `web-design-guidelines` 的上游仓库没有声明许可证。
- `impeccable.cmd`（Windows 启动器）没有在 Windows 上跑过。

### 📁 Files Modified

- `.agents/skills/`（更新 `frontend-design`；新增 8 个 skill 目录和 `README.md`）
- `skills-lock.json`、`.gitattributes`
