## [2027-01-01 17:19] | Task: 移除独立 Git Review

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex 本地工作树，macOS

### 📥 User Query

> 用工作树和分支隔离并行任务。删除很少使用的独立 Review，保留看改动规模的办法。GitHub 面板先以独立 HTML 讨论，代码另提 PR。

### 🛠 Changes Overview

范围涉及桌面端、工作区插件、Host 协议、共享类型、站点和文档。

- 删除右栏「改动」、输入框摘要、`/review`、快照读取、变更通知、六个方法和 Git Worker，随功能移除专属测试与夹具。Host 向旧客户端报告 `gitReview: false`。
- 顶部菜单打开及操作完成时读取当前目录的统计，保留分支、提交和推送。限制新文件的读取量，区分零行变更、部分统计、读取失败和无变更。轮尾文件差异继续使用当轮数据。
- 增加首次提交、新文件、重命名、子目录、暂存内容和按需读取测试。同步官网演示与说明，收紧原生按钮和无障碍例外。

### 🧠 Design Intent (Why)

并行任务用工作树界定范围。只在用户打开工作区菜单时统计未提交变化，减少会话切换与运行结束时的后台工作。以同一基点和依赖构建，桌面渲染主入口从 1,771.72 kB 降到 1,729.07 kB，gzip 从 571.95 kB 降到 560.57 kB。这是构建体积对比，未测运行时 CPU 和内存。

### Unverified & Leftovers（未验证与遗留）

- Playwright 启动隔离 Electron，验证输入框、右栏、Markdown、临时 Git 仓库的变更显示及提交按钮启停。浏览器 mock 验证深浅主题和窄窗的本轮改动。Computer Use 连接超时，未覆盖原生操控。未对真实远端执行提交或推送操作验收。
- 窄窗长会话代码块的可访问性检查在删除前后均报相同问题，见[技术债表](../../exec-plans/tech-debt-tracker.md)。覆盖率脚本使用 macOS 真实临时路径复测通过。
