## [2026-12-04 20:00] | Task: Space V1 前端（批 0–4 和验收后修复）

### 🤖 Execution Context

- **Agent ID**: `主会话编排（Claude Opus 5.5），执行者：Opus / Sonnet worker`
- **Base Model**: `Claude Opus 5.5、Claude Sonnet 5.5`
- **Runtime**: `Claude Agent SDK 后台任务，worktree multe-agent-v1`

### 📥 User Query

> 终版 demo 确认；三处取舍和十条产品决定都按建议；写前端计划并直接执行，晚上手动验收。

### 🛠 Changes Overview

**Scope:** `util/shared`（space、ipc、desktop-bridge、harness-evolution）、`space/*`、`im/subscription`、`im/im-webhook`、`harness-evolution/harness-engineer`、`core/runtime/startup`、`apps/desktop/src/{main,renderer}`、设计文档

**Key Actions:**

- **界面规范**：`front-space-V1-界面规范.md` 把终版 demo 和用户定的十条写成规则；接口与界面清单第 8 节逐条写了结论。
- **后端补口**：
  - Space 列表全局事件 `observeAll`；
  - `markViewed`；「有结果」改成从事实推出，看过的轮次存进 `viewed.json`，重启后保留；
  - 留下提议可以点「不用」；
  - 名册 `previewDelete`；
  - 生成的密钥只在那一次返回明文；
  - 自进化概览按 Agent；
  - 「等你决定」= 审批 + 留下提议 + 订阅提议；
  - webhook 的 `endpoint`；`retryReply`。
- **桌面接口层**：
  - agents、spaces、subscriptions 三组 IPC；
  - 名册、Space 列表、单个 Space 三路推送：先给快照，Host 重启后重新接上；
  - 错误带 `code`；
  - 新建会话带 `agentId`，只收全局 Agent；
  - `?mock=space` 浏览器场景。
- **Space 工作台**：
  - 标签栏和星点：星点只在顶部 Agent 标签之间飞；
  - 每个标签是一条真会话；信、结果通知、提醒卡、外部事件、留下卡、订阅提议卡；
  - 审批托盘和状态胶囊；
  - 右栏：动态、看板、成员、库，加会话面板；
  - Space 设置页和订阅表单；归档和删除；左栏 Space 分区。
- **Space 外的界面**：名册页、新建会话选 Agent、会话行首头像、普通会话长出 Agent、自进化页按 Agent 筛选、设置页「来源账号」。
- **删除**：开发版开关 `space-demo-enabled.ts` 和全部旧演示代码，净减约 3800 行。

### 🧠 Design Intent (Why)

后端第一版已经能跑，但界面还是演示壳。这次用终版 demo 一次定下全部界面，接上真实数据。Space 对所有用户开放。界面层只经 `api/<领域>` 调主进程；每个 Space 标签就是一条普通会话，复用现有的消息组件，跟侧边对话的接法一样。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - Electron 实机：写这份时没跑（agent-desktop 没有辅助功能和录屏授权）。之后 Codex 用开发版 Electron 做了基础验收，11 项 10 过（报告在本地 tmp，不进仓库）；查出的「从设置返回丢失 Space」已修，提交 d19ff9da。没覆盖真实飞书/邮件/GitHub、自进化非空数据、Webhook 实际投递，留给用户手动验收。
  - 左栏顶部的「新建 Space」按钮保留，和 Space 分区的「+」并存（用户 2026-12-04 定）。
  - 浏览器 mock 里没覆盖「长出 Agent」的完整链路和加载中。
  - 来源账号对话框里的一次性密钥：三种账号类型都没有生成字段。
- **给用户的手动验收清单**：
  1. 左栏：Space 分区、「等你决定」数、已归档展开；属于 Agent 的会话行首是它的头像。
  2. 点 Space 分区的「+」新建 Space：填名字、说明、工作目录，拉两个成员。
  3. 对协调 Agent 说一件要派给成员的事。看这几处：
     - 星点只在顶部标签之间飞；
     - 看板多一条任务；
     - 成员标签出现「有结果」点，打开后消失；
     - 协调 Agent 的对话里有结果通知。
  4. 让成员跑一条要批准的命令：看托盘和「等你决定」；模型入口只有一个。
  5. Space 设置：基本（失焦保存）；订阅（webhook 显示真实地址，密钥只显示一次）；成员；归档与删除。
  6. 订阅提议：点「同意并填写」，选账号保存；再试一次「不用」。
  7. 归档后发消息被拒，并写明原因；取回。
  8. 名册：「我的 Agent」排第一；详情页的配置只读；新建、编辑、删除（看影响说明）；在它下面新建会话。
  9. 自进化页按 Agent 筛选；设置 › 来源账号的增改删（不填真实密钥）。
  10. 普通会话长出 Agent：起名、头部常驻、留下后进名册。
- **等用户定**：左栏顶部的「新建 Space」按钮要不要去掉（和分区里的「+」重复）。C1 改 `Sidebar.tsx` 时被权限拒绝，没改。
- **遗留**：
  - 审批数量变化没有专门的事件；
  - 「你停下了这一轮」没有数据来源；
  - 信的正文只有 80 字预览；
  - 没有终端面板；
  - 订阅服务和 im-webhook 之间没有跨包集成测试；
  - Host 一侧条目的自进化策略（后端遗留，见 tech-debt-tracker）。

### 📁 Files Modified

- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`（新）、`front-space-V1-接口与界面清单.md`、`front-space-工作台设计.md`、V1-01 到 V1-06、`docs/design-docs/frontend/` 六份规范
- `packages/util/shared/src/{space,ipc,desktop-bridge}/`、`packages/space/*`、`packages/im/{subscription,im-webhook}`、`packages/harness-evolution/harness-engineer`、`packages/core/runtime/src/startup/profile-services.ts`
- `apps/desktop/src/main/space/`、`apps/desktop/src/main/runtime-v2/`、`apps/desktop/src/renderer/{api,mock,components/space,components/settings,components/sidebar,session}/`
