## [2026-12-13 03:12] | Task: 服务边界 V2、V3 真实窗口联合验收与修复

### 🤖 Execution Context

- **Agent ID**　独立窗口验收者核验。V2 B、C 和 V3 A 分别修复服务、桌面和借手问题。
- **Base Model**　后端归 Codex，界面归 Opus。执行者 high，独立复验 xhigh。
- **Runtime**　macOS，真实 Electron 45.2.3 开发窗口、CDP、回环 CLI、中继和模拟模型。关闭渲染模拟，未用 Computer Use。

### 📥 User Query

> 在一个真实窗口联合检查远程成员、审批、断线恢复和协调者借工具。用执行端记录核对界面结果，修复首轮问题。

### 🛠 Changes Overview

- **首验**　启动时为 `33e29d1d`。31 项中 21 通过、10 失败、0 未覆盖。成员等待状态和运行状态的两个失败点同属订阅问题。合计 9 项必改。
- **服务和投影**　`37e03bf9` 让实时命令预览沿用审批的脱敏规则，历史和详情保留实际来源。补按会话恢复借手审批的主进程断言。
- **具名订阅**　`3e9baff7` 让名册、Space 列表和单个 Space 的订退按键串行，覆盖本机、跨主机转发和重试。Space 先监听再读现状。重开远程观察补发任务更新。
- **渲染进程**　`1121416a` 修七项。首次派活前只显示成员资料。直接发信即时显示正文。离线改权限失败保留原值并报错。托盘按请求号处理连续审批。快照确认同轮结束后重读历史并恢复输入。协调者刷新后恢复借手审批。历史行保留来源。

### 🧠 Design Intent (Why)

旧退订晚到会取消新订阅。此时执行端已经结束，窗口还在等待。切页期间也可能漏掉终态。按键排队、重开后重读和核对运行号一起处理这些情况。借手另需区分展示文本与执行参数，避免审批时已遮盖的片段在实时标题里重新出现。

### Unverified & Leftovers（未验证与遗留）

- 首验未通过。先发文件后刷新、直接发信正文、离线权限、连续审批、状态更新、快速完成、借手审批恢复、历史来源和实时脱敏均有失败。未发现持久化消息丢失或未经批准执行的证据。逐项见 [V2 执行记录](../../exec-runs/20261212-service-boundary-v2/execution-process.md)步骤 9。
- 修复期间 CDP 复测 Space 订退和名册各 24/24。离线权限与连续审批只做局部复测。借手后端用编译模块与真实回环订阅验证。
- 首验期间开发监听发生增量编译，后半段未单独核实加载版本。首验未另测借手待答时断线、多主题多尺寸、真实服务器或真实模型。离线错误的语言和一次性许可按钮命名仍待处理。

### 📁 Files Modified

- `apps/desktop/src/main/remote-hosts/desktop-adapter.ts`、`apps/desktop/src/main/remote-hosts/observations.ts`、`packages/connections/connections/src/forward-ownership.ts`、`packages/space/space/src/host.ts`
- `packages/client/client/src/sessions/tool-card.ts`、`apps/desktop/src/main/test/hand-presentation.test.ts`
- `apps/desktop/src/renderer/App.tsx`、`apps/desktop/src/renderer/components/space/`、`apps/desktop/src/renderer/components/messages/ServerTag.tsx`

- `packages/util/shared/src/session/stream-events.ts`、`packages/client/client/src/live/`、`apps/desktop/src/main/remote-hosts/approvals.ts`
- `apps/desktop/src/renderer/components/messages/ApprovalParts.tsx`、`apps/desktop/src/renderer/components/messages/DeleteFileBlock.tsx`、`apps/desktop/src/renderer/components/space/dock/ApprovalTray.tsx`

### 第二、三轮

- 二验 `e8bd0108`。首轮九项过八项。切回后仍不能答。另有托盘答完输入卡住、实际工具名缺失、重连后仍报离线。共四项。`85835320` 重订阅时同步任务。`2ef35ba9` 保留同轮待答、补工具名、清旧错误。
- 三验 `e4ecd9a5`。恢复后批准到结果之间丢来源，作答前缺读取目标和 Bash 理由。`61984c05`、`d0da1f87` 补齐预览和运行行。

### 第四轮审批展示

- 四验 `d0da1f87`。原三项在八条恢复路线都通过。新增六项。写入缺目标，写入和列目录丢来源，本机丢命令或读取目标。Bash 结果仍显示等待，失败历史重复来源。目录历史误写当前目录。`7899f519`、`b8eac10c` 修复。
- **待用户确认**　`tool_approval_required` 的新增字段为 `origin`、`preview`。Host 方法、模型输入和日志不变。

- 主进程统一实时待答和恢复预览，重订阅先补齐同一调用的展示输入。借手只取审批里已脱敏的命令、理由和资源。本机复用准备事件，恢复时按调用号读取详情。共享事件增加可选来源和预览。
- 客户端让内联卡、运行行和结果保留目标与来源。历史只使用本页同一调用和来源的审批资源补目标，借手目录不明时保持遮盖。前端另行修正托盘摘要回退和失败行来源去重。
- 联合工作树通过真实开发窗口 CDP 自测。命令、读写、目录、编辑和删除分别覆盖本机与借手、原页与恢复、待答到历史四阶段。通用工具在窗口里无需单独审批，另用主进程到客户端的测试覆盖独立待答。借手搜索表达式没有可用的脱敏字段，留待后续。

### 第五、六轮

- 五验 `b8eac10c`。第四轮六项通过。前三轮 16 项各至少一条路线通过。七类工具在本机和借手、原页和恢复、四阶段共 112 项，过 110 项。两处都因列目录审批截掉路径末段。`73769357` 保留末段和完整悬浮路径。实时删除行显示文件名。
- 六验 `73769357` 通过。五笔目录审批共 25 个画面，45 处目标可辨。四阶段抽查 56/56。拒绝删除后两份文件未变。未穷举恢复组合或断线矩阵。成功删除历史可能省略路径末段。拒绝历史只显示拒绝和适用来源。详见 [V2 执行记录](../../exec-runs/20261212-service-boundary-v2/execution-process.md)步骤 11–15。
