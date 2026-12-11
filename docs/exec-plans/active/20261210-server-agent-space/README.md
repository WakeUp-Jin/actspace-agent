# 服务器上的 Agent 进 Space

## 目标

连上的服务器出现在名册里；配了模型的能拉进电脑上的 Space 当 Worker Agent，收信、派活、发信、读写看板、用 `send_file` 在电脑和服务器之间发文件；每个 Space 里可以在设置中关成手，只把工具借给协调 Agent。

设计：[服务器上的 Agent 进 Space](../../../design-docs/多智能体协作/agent-space-服务器Agent.md)（下称「设计」），界面：[Space 界面规范](../../../design-docs/多智能体协作/front-space-V1-界面规范.md) 第 23 节，视觉：[demo](../../../design-docs/多智能体协作/server-agent-space-demo.html)（第 8 项「乙」，其余「甲」）。

## 范围

- 包含：设计第 4–13 节的全部内容，界面规范第 23 节，A4 头像。
- 不包含：设计第 1 节「不做的事」和第 15 节「以后再做」；服务器上的 Space 入口；本机 Worker 往服务器发文件；npm 发布。

## 约束

- 其他会话共用这个工作区：执行者不跑 `git add/commit/stash/checkout`，只改自己包的目录。
- 新包、新依赖要 `pnpm install`，先 `export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897`。
- 界面不加解释性的灰色说明文字（[文案规范](../../../design-docs/frontend/front-文案与状态表达规范.md) §2 第 8–9 条）。
- 旧服务器（没有 `space-member` 能力）不能当服务器成员，加成员时拦住，见设计第 5 节。

## 风险

| 风险 | 缓解 |
| --- | --- |
| 远程运行器重写记录时漏写或重复，Space 的结果通知拿不到最终回复 | D 的测试用假的服务器事件流覆盖：正常一轮、插入、断线补写、重复事件、审批 |
| 反向通道在断线时挂住工具 | 电脑不在线立即失败，60 秒超时；B 的测试覆盖两种 |
| 手的工具按会话筛选改了现有行为（普通会话） | D 的测试锁住：普通会话仍按设置总开关，Space Worker 看不到，协调 Agent 只看到本 Space 关成手的 |
| 去掉「运行位置」里的远端机器后，已有远程会话找不到入口 | E 只删新建时的选择；已有远程会话的状态行照旧显示服务器名 |

## 工作包

| 包 | 做什么 | 能改的目录 | 依赖 | 写法 | 执行者 | 验证命令 |
|---|---|---|---|---|---|---|
| A 契约 | 共享类型、协议方法和事件、桌面端接口 | `packages/util/shared/src/` | 无 | 步骤，见 [pkg-a.md](pkg-a.md) | Codex（gpt-6.1-sol high） | `pnpm --filter @actspace/shared typecheck && pnpm --filter @actspace/shared test` |
| B 服务器侧 | 设计第 7、8、9 节服务器那一半 | `packages/host/agent-host/`、新包 `packages/server-agent/tool-space-remote/`、`apps/cli/src/runtime-v2/`、`packages/core/runtime/src/plugin-catalog.ts` | A | 分工 | Opus | 见下文 B |
| C 电脑侧 Space | 设计第 4、5、9 节电脑那一半 | `packages/space/` | A | 分工 | Opus | 见下文 C |
| D 远程运行器和接线 | 设计第 6、10、11、12、13 节 | `packages/core/runtime/`（`plugin-catalog.ts` 除外）、新包 `packages/server-agent/remote-runner/`、`packages/hand/tool-remote-hand/`、`apps/desktop/src/main/` | A；联调要 B、C | 分工 | Opus | 见下文 D |
| E 界面 | 界面规范第 23 节 | `apps/desktop/src/renderer/` | A | 步骤，见 [pkg-e.md](pkg-e.md) | Sonnet | 见 pkg-e.md |
| F 验收 | 全部检查、EV2 真机、收尾文档 | `docs/`、`tmp/acceptance/` | B–E | 步骤，见 [pkg-f.md](pkg-f.md) | Sonnet | 见 pkg-f.md |

批次：批 1 = A；批 2 = B、C、D、E 并行（目录不重叠）；批 3 = F。批 2 里 D 依赖 C 的服务接口：D 先按设计和 A 的类型写，C 完成后由我核对接口再让 D 联调。

新包都放 `packages/server-agent/` 下（新建这个分组和它的 README，由 B 建目录和 README，D 只加自己的子包）。`packages/core/runtime/package.json` 归 D：B 的新包要的依赖行写在 B 的报告里，由 D 加。

### B 服务器侧（Opus，分工）

做什么：

1. 反向通道：仿 `HostApprovalBroker` 做一个挂起-回答的 broker；`desk.reply`、`desk.pending` 两个方法；`kind: "desk-calls"` 推到 `host` 主题；电脑不在线（`host` 主题没有订阅者）立即失败，60 秒超时（`send_file` 按大小放宽）。
2. `files.place`：上传完成的文件复制到工作区 `actspace-received/<Space 名>/`，删暂存，重名加 ` (2)`，名字过滤和真实路径复查，加进按 Host 状态拦新活的方法表。
3. `sessions.create` 收 `spaceMember: { spaceId, spaceName }`，写进文件头的 `space`（角色 `worker`）；`tasks.submit` 收 `spaceContext`，放在任务原始内容之外。
4. `HostArtifacts` 提前到 Harness 启动前创建，和 broker 一起作为 Host 端口给插件；`host.describe` 的能力列表加 `space-member`。
5. 新插件包 `tool-space-remote`：`message_agents`、`board_read`、`board_update`、`send_file` 四个工具，名字、参数、说明从 C 抽出的 `@actspace/tool-space/definitions` 导入（C 第 0 步），不 inject Space 服务；那一步完成前先写别的部分。一个上下文源，按文件头 `space` 给工具、把 `spaceContext.system` 接在系统提示后、`notices` 放在输入前。
6. 进种子：`plugin-catalog.ts` 加这一行，种子默认装。

验证：`pnpm --filter @actspace/agent-host test`、新包的测试、`pnpm --filter @actspace/cli test`、`pnpm check:packages`。测试要覆盖：电脑不在线立即失败、超时、`desk.reply` 未知 callId 报 CONFLICT、`files.place` 拒 `..` 和符号链接、`spaceContext` 每轮不同不触发 CONFLICT、带 `space` 文件头的会话才看得到四个工具。

### C 电脑侧 Space（Opus，分工）

做什么：

0. 先做这一步并告诉我：把 Worker 的 `message_agents`、`board_read`、`board_update` 和新的 `send_file` 的定义（名字、说明、参数 schema、给模型看的文字）抽成 `tool-space` 的子路径导出 `@actspace/tool-space/definitions`，不依赖任何服务，B 要在服务器上用。
1. 名册：服务器 Agent 记录（`agt_srv_<hostId>`、`origin: "server"`），提供写入、改名、改角色、删除的方法给桌面主进程调；不能被用户改（`SERVER_READONLY`）；坏记录跳过。
2. Space：服务器成员（`location: "server"`、`serverMode`），不建工作树；`setServerMode`；给手发信、派活返回设计第 5.2 节那句话；连回来时叫醒信箱里有信的服务器成员（提供方法，D 在连接恢复时调）。
3. 库：接收服务器发来的文件，写进 `spaces/<id>/received/<服务器名>/`，交付记录带 `from`。
4. `tool-space`：名册摘要的两种服务器标记；协调 Agent 的 `send_file`（只在有开着的服务器成员时可见，执行时调桌面端给的端口上传）。

验证：`pnpm --filter "./packages/space/*" test`、`pnpm check:packages`。测试覆盖：服务器 Agent 不能删改、手不收信、开关切换、`received/` 重名、摘要里的标记、协调 Agent 没有服务器成员时看不到 `send_file`。

### D 远程运行器和接线（Opus，分工）

做什么：

1. `agent-factory` 分流：会话所属 Agent 有 `server` 时，按成员 `serverMode` 走远程运行器或直接结束（设计第 6 节）。
2. 新包 `remote-runner`：一轮怎么跑（第 6.1 节）、提示（6.2）、按本机格式重写记录（6.3，含 `request/header.remote`）、不生效的功能的拦截（6.4）、断线和重启恢复（第 11 节）。服务器调用能力从 Host 端口拿，和 `tool-remote-hand` 一样。
3. 手的工具按会话给（第 12 节）：`registerMainAgentTools` 加可见性判断，开关和成员变化时重新同步。
4. 桌面主进程：服务器增删改名、角色变化时同步名册；订阅 `desk-calls`，按方法调 Space 服务后 `desk.reply`，连上后拉 `desk.pending`；连回来叫醒成员；审批映射（本机成员会话 → 远程会话）；`spaces.setServerMode` IPC；放行「远程 + 服务器 Agent」（`ipc/guards.ts`）；`desk.*`、`files.place` 加进只许主进程调的方法表。
5. 给 C 的 Space 服务两个端口（接口和 C 对齐，我来核对）：查服务器的连接状态和能力（加成员时拦旧服务器、手不收信时判断）；把电脑上的文件发到服务器成员（`uploads.*` 加 `files.place`，协调 Agent 的 `send_file` 用）。

验证：新包和 `@actspace/runtime` 的测试、`pnpm --filter @actspace/desktop test:main`（或该包现有的主进程测试命令）、`pnpm --filter @actspace/desktop typecheck`。测试覆盖：设计第 6.1 节八步、插入、断线补写不重复、审批写进本机后托盘能列出并带 `hostId` 决定、普通会话的手工具不变。

## 验证方式

- 每包自己的命令（上表）。
- 批 3：`./scripts/ci.sh`、`pnpm check:docs`、EV2 真机流程（pkg-f.md）。

## 进度记录

- [x] 2026-12-10 设计、界面、头像定稿；写计划前的核实写进设计第 16.1 节。
- [x] 批 1：A（2026-12-10，Codex 2 分半）。shared 类型检查、468 项测试、lint 通过；`SpaceManager` 缺 `setServerMode` 留给 C。
- [x] 批 2：B、C、D、E（2026-12-10）。补做：服务器种子保留 `session_history`、`send_file` 工具行标题和字节数、成员 `displayName`、重启后接着观察远程那一轮；`check:packages` 通过。
- [ ] 批 3：F（2026-12-10 已派）。

## 决策记录

- 2026-12-10：远程记录不原样抄进本机日志，按本机格式重写（设计第 6.3 节），原因是本机日志的编号和压缩记录对不上。
- 2026-12-10：A 交 Codex，B、C、D 交 Opus（分工计划，任务说明写短），E、F 交 Sonnet（步骤计划）。
- 2026-12-10：D 实现时的偏离（F 写回设计）：审批走本机 broker，托盘按 `origin.serverId` 标服务器；不写压缩记录；工具结果产物原样复制；用户停止后 10 秒服务器没确认，本机先记取消，不再抄那一轮的尾巴；断线时做的审批决定重连后重投；`desk` 调用经本机入口 socket，复用外部引擎的身份令牌校验；电脑退出时不取消服务器那一轮，重启叫醒后从已抄的最后一步补抄。
- 2026-12-10：B 的偏离：服务器上 `tool-space` 看到 `actspace.host.space-remote` 端口时只登记 `session_history`，四个 Space 工具由 `space-remote` 给；Space 名存在服务器的 `host-space-members/`。C 的偏离：重名后缀加在扩展名前（`report (2).md`）；移除服务器时同步删名册记录；给手派活在建任务前拒绝；成员记录存 `displayName`。

## 执行模式

编排模式，做法见 `docs/ORCHESTRATION_GUIDE.md`。
