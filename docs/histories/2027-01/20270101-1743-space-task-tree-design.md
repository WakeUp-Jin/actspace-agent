## [2027-01-01 17:43] | Task: 写 Space 任务树的设计稿

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> 现在的看板太平淡了。Space 以后要协调上百甚至上千个成员，看板只是一张列表的话意义会很小。DeepSeek Harness 最近出了「任务树」，任务可以嵌套，这种结构才撑得起上千个 Agent。看板要重新升级：成员怎么领任务、协调 Agent 怎么写树，都要考虑。不着急实现，先讨论，但要先分析 DeepSeek Harness 的源码。
>
> （讨论后选定）子树负责人为主线，第一步先做只派不领的树，认领只留字段。按这个方向写设计稿：数据结构、工具、提示词、回报去向、界面草图。

### 🛠 Changes Overview

**Scope:** `docs`（只有文档，没有代码）

**Key Actions:**

- **DSH 源码调研**（`docs/references/dsh-task-tree-20261229.md`）：DSH 里任务树和 Team 看板是两套互不相通的东西。树只有一个写的人、子 Agent 不碰树；认领在平的 Team 看板里。记下了数据、工具、上限和放进上下文的量。
- **设计稿**（`agent-space-任务树.md`）：任务加 `parent`、`assignee` 可以没有、多一种「待派」；叶子才有状态，分组靠算。分三步：只派不领的树（新增 `board_plan`，`assign_task` 能派树上已有的任务，`board_read` 改成有界）、子树负责人（任务派给谁谁就负责下面的子树，结果通知改发给上级）、认领（只说明留的位置）。另有界面草图、存储和性能、不做的事、需要用户确认的十条、风险。
- **概念决策**：加 K8–K10（任务改成树、子树负责人为主线、分步做且认领以后再说），来源都是用户；层次表和「以后再做」跟着更新。
- **入口**：专题 README 登记设计稿，V1-05 开头加一句指向它，参考资料 README 登记调研。

### 🧠 Design Intent (Why)

只把列表画成树解决不了规模问题：每件活都由协调 Agent 派、每个成员每轮结束都通知它，瓶颈在它一个人身上。所以主线定成子树负责人，让每个 Agent 只面对自己下面的十来个下级。

第一步故意不动 K1、K2、K7：写树和派活分成两个工具，写树不发消息，所以「看板变化不叫醒人」不用改；树上没派人的任务叫「待派」，它等的是派活的人，不是来领的人。

设计稿里用户明确定的只有三条，其余都标成提议，没有写进概念决策。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有代码，没有可跑的东西。上限（6 层、一批 200 条、5000 条没做完的任务）是估的，实现前要用规模测试校。
- **遗留**：设计稿第 12 节的十条等用户确认；确认后再排执行计划。第二步的回报去向规则要在实现前拿几种出错的情况逐个走一遍。

### 📁 Files Modified

- `docs/design-docs/多智能体协作/agent-space-任务树.md`
- `docs/design-docs/多智能体协作/agent-space-概念决策.md`
- `docs/design-docs/多智能体协作/agent-space-V1-05-共享看板.md`
- `docs/design-docs/多智能体协作/README.md`
- `docs/references/dsh-task-tree-20261229.md`
- `docs/references/README.md`
