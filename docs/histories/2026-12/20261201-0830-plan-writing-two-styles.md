## [2026-12-01 08:30] | Task: 计划编写指南改成两种写法

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 最近两个功能的会话 token 花费高、做得慢，看看是不是流程问题。计划切得太细，适合低一级模型照着做，但费 token；现在执行者大多是 Opus。希望两种计划结合：写计划前先问用哪一种。

### 🛠 Changes Overview

**Scope:** `docs/`

**Key Actions:**

- **PLANS_GUIDE**：「任务粒度」（要求拆成小任务）换成「两种写法：分工计划和步骤计划」。按工作包选写法，默认 Opus 执行写分工计划、Sonnet / 夜间 Codex 执行写步骤计划；动笔前先问用户；计划写前调研交给 Sonnet 子智能体，最多 10 个、问题不重叠；分工部分正文 8KB 以内，不另写 `orchestration.md`、`packages.md`。就绪检查和自审按两种写法区分。
- **ORCHESTRATION_GUIDE**：「编排文档」改为「编排写在计划里」，批次表加「写法」一列；检查时不为每批另派验证子智能体。
- **计划模板**：「里程碑」换成「工作包」表，执行模式补上编排模式。

### 🧠 Design Intent (Why)

查 11-29、11-30 的会话日志：自写插件底座会话里，主 Opus 会话按细计划逐任务亲自执行，占了主会话开销的 71%；目录布局计划正文 56KB，每个 worker 都要读；开局调研子智能体范围重叠。写文档（含 exec-runs）只占约 5% 的轮次，不是主因。原指南「拆成小任务」和编排指南「交接粒度能大就大」互相矛盾，Agent 照前者写出过细的计划。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：新写法还没在真实计划上用过，下一份计划时看效果。
- **遗留**：进行中的 `docs/exec-plans/active/20261130-directory-layout/` 仍按旧格式（含 `orchestration.md`、`packages.md`），沿用到完成。`opus-worker` 子智能体在日志里记录的模型是 Sonnet，是否真跑在 Opus 上未核实。

### 📁 Files Modified

- `docs/PLANS_GUIDE.md`
- `docs/ORCHESTRATION_GUIDE.md`
- `docs/exec-plans/templates/execution-plan.md`
