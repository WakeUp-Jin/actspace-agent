# 服务边界 V2 服务之间的往来 — 执行过程

## 基本信息

- **关联计划**　[V2 服务之间的往来](../../exec-plans/active/20261212-service-boundary-v2/README.md)。前一阶段见 [V1 执行记录](../20261212-service-boundary-v1/execution-process.md)。
- **执行模式**　夜间，按包编排。分支 `refactor/server-desktop-boundary`。执行者 high，独立复验 xhigh。
- **开始时间**　2026-12-12。A 从 `b6f91e7f` 开始。下文用北京时间，时分取自提交。
- **结束时间**　执行中。A 复验通过。B 实现完成，等独立验收。C 四处模拟场景通过。真实 Electron 合验未做。

## 执行时间线

步骤按交付关系排列。A 补契约期间，B、C 并行。报告、脚本和日志路径相对 `tmp/service-boundary/`。各组测试有重叠，不相加。

### 步骤 1　2026-12-12 21:37–21:58　A 接通两端调用

`65601646` 含 A 的部分改动。`0a818abe` 完成首版。见 `v2-a-report.md` 的调用关系和权限表。A 负责共享协议、Host、客户端、连接、名册、手和主进程转发。两端分别保存配对身份、方向、开关和权限上限。请求只走一跳。发件箱和执行方按原调用号核对受理与结果。

**开工时委托 A 的四项决定**

1. 发件箱每项按序列化 JSON 的 UTF-8 字节计，最多 768 KiB。给 1 MiB 的帧留封装空间。
2. 最终回复最多 64 KiB。按 UTF-8 完整码点截断，记录截断标记。
3. 远程名册本机编号用 `agt_peer_<服务编号长度>_<服务编号>_<实例编号>`。保留前缀，最长 238 字符。长度能区分含下划线的地址。离线可解码，授权仍查绑定。
4. 根调用最后一轮进入终态时，汇总已持久化且属于它的子会话轮次。按原号去重后冻结，迟到事件不改结果。

**P0 留下的检查**　混用入口和来源的代次会漏增量。外层 `epoch` 属于入口。只在同一来源服务、同一来源代次内比较游标。订阅按连接、局部编号和上游代次隔离。A 测同号订阅、断线重连和反向改权限。A、B 复验首次确认丢失和投信前重启。B、C 合验同时答复、裁决落盘前中止、权限同步和多实例切换。

| A 首版自测 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm --filter @actspace/shared --filter @actspace/agent-host --filter @actspace/roster --filter @actspace/hand-service test` | 501、204、48、19，共 772 项通过 | `v2a-finalunit.log` |
| `pnpm --filter "./packages/connections/*" test` | 32、3 项通过 | `v2a-recheck.log` |
| `pnpm build && pnpm test:agent-host:process` | 61 通过，1 条件跳过 | `v2a-finalbuild2.log` |

### 步骤 2　2026-12-12　A 首验退回两项，复验通过

依据 `v2-a-verify.md`、`v2-a-report.md` 和 `v2-a-verify2.md`。修复合入 `e4da3879`。

1. **并发首信卡住**　首条消息还在准入时，调度器可能被回收。另一条消息留在暂停队列。`agent-service/src/service.ts` 在取得调度器前先保护会话。准入、读配置、落盘和调度完成后才释放本次占用。并发请求被拒也不撤掉另一条的保护。
2. **查询或取消报错写出假终态**　对端已受理，连续三次报错仍可能把真结果挡住。`connections/src/{calls,call-store}.ts` 分开统计。只有三次实际提交遇到服务错误，且每次按原号明确查空，才判失败。查询或取消连续三次报错后持久化重试时间。间隔为 2、4、8、16、30 秒，之后每 30 秒重试。重启后仍能收真结果。

执行者重跑连接两包，32、7 项通过。`node --test --test-concurrency=1 scripts/test/peer-calls.test.mjs scripts/test/v2-call-execution.test.mjs` 19 项通过。见 `v2a-fix1-all.log`。

独立复验在 `0a818abe` 上隔离四份修复文件。用两套 CLI 和模拟模型，投信与叫醒用持久化测试接收端。先用旧实现复现。修后 34 个绑定的 68 次并发首信及后续调用都完成。核对 18 个数据库、96 条调用。94 对收据相同，2 条确认未受理。8 条本地取消无投递。另 88 条各有两名收件人。投信、叫醒各 176 次，重复回调 0，待办 0。见 `verify-v2a/r2/audit.log`。两项必改通过。未验永久失联且始终无法确定是否受理的结局。此次未验 B、C 或真实界面。

### 步骤 3　2026-12-12　A 分三次补契约（`e4da3879`）

1. **成员面板**　共享契约和主进程接 `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission`、`spaces.markViewed({spaceId, viewId})`。远程已读用 `binding.memberId`，本机用会话号。`member.ensure` 和调用收据回传实际工作目录。目录不进入地址。
2. **工具和文件**　删 `desk.reply`、`desk.pending`、旧事件、用户 `files.place` 和旧成员上下文。CLI 改装配 `memberFiles`。成员走 `MemberOperation`，手走 `HandOperation`。发给成员先确保会话，再分块上传和落地。反向用 `file.send` 和 `file.read`。两边都按原交付号查 `file.lookup`。前两次的 IPC 检查覆盖 227 个通道。见 `v2a-contract2-*.log`。
3. **历史代次**　V1 E 第四次复验证明序号和游标都相同也可能拼错页。会话头持久化非负整数 `historyGeneration`。新建和分叉从 0 开始。编辑重写前缀时加一，和新前缀一起替换。追加、重试、改名、重启不加。缺字段的旧文件头拒读。页面和观察快照都传代次。订阅代次和服务代次另算。

`node tmp/service-boundary/v2a-contract3-two.mjs` 两次通过。两套 CLI 先改第三问再改第二问。两版末序号同为 135，游标同为 44，代次分别是 1、2。直读、转发、早期页和观察一致。见 `v2a-contract3-two.log`。这里只验证服务给出的依据。V1 E 的离线缓存仍等复验。

### 步骤 4　2026-12-12 23:33　B 切换 Space 成员（`e4da3879`）

`v2-b-report.md` 记录实现和自测。Space 接本机和远程成员，统计读取调用小结。连接、审批、Host、Runtime 和 Space 工具改按当前任务取回程。删除 `packages/server-agent/remote-runner`、`ApprovalMirror`、`server-agents.ts` 和旧通道。旧名册 16 个断言场景改测新成员、文件和调用。

**五项决定**

1. 按配对代次、Space、成员、实例绑定。移出或确认实例删除后，同名重发也要重新加入。首次调用或发文件才在执行方建会话。本机会话号留空，执行会话号只进远程地址。外部引擎留在本机。
2. 只读已完成的调用小结。沿用 A 的结算点。成员移出仍保留统计。缺模型费用明细时不均摊，总费用取小结。
3. 面板按成员号和请求号定位。重送核对原文和发送者。确认未收才重送。结果、取消、提醒各有稳定通知号。投信和叫醒分开记。群发恢复沿用原文和收件人，全部完成后清进度。
4. 每个绑定串行处理审批和改权限。执行端在同一事务内提交决定、生效值、版本、会话补写和同步任务。重启先补已提交决定和许可。失联查原号，旧版本不能覆盖新值。
5. 归档和恢复按绑定排队，先查方向与权限。切手保留已开跑的任务和工具回程，拒绝新任务，按原号取消未开跑的调用。文件按交付号、摘要和绑定去重。

**双服务验证**　`node --test scripts/test/v2-space-restart.test.mjs` 5/5。每例独立启动两套 CLI 和模拟模型。见 `v2-b-duo.log`、`v2-b-duofinal.log`。V1 转来的四项均为 B 自测通过。

| 原问题 | 断言结果 |
| --- | --- |
| 持续服务错误 | 三次提交失败且确认未收后报告失败，下一任务能跑 |
| 查询限流 | 保留原号和原文。查空后才重送 |
| 续跑用尽 | 只续 1、2、3 次。按本链结算。旧调用号停不了新任务 |
| 调用方在半句时重启 | 观察、读页和聊天投影都只有一条完整回复。执行、用量、结果和协调者入箱各一次。本机无代理日志 |

**其余自测**

- `node --test --test-concurrency=1 scripts/test/v2-member-tools.test.mjs scripts/test/v2-member-approval.test.mjs scripts/test/peer-calls.test.mjs` 20/20。双向文件断块重试和丢收据后字节一致。撤销重配后旧绑定写入被拒。两人同时答只有一个决定。提交前中止无收据，提交后补写前中止可查收据，许可只补一次。见 `v2-b-peer.log`、`v2-b-approval-Io2A6Z/real.log`。
- 多实例切手、十分钟提醒和归档丢确认用独立存储和可控传输。甲继续，排队的乙和离线的丙各取消、通知一次。另一实例切手被拒。重开后提醒不重计，归档与恢复各一次。见 `v2-b-resume2.log`。
- `pnpm --filter "./packages/space/*" --filter @actspace/stats-read-model --filter @actspace/runtime --filter @actspace/agent-host test` 7 包 149 文件 866 项通过。见 `v2-b-filtered3.log`。`pnpm check:packages` 通过，101 份清单、76 个插件、84 页文档。插件身份、契约矩阵、热路径、规模和文档检查通过。规模检查仍有 6 个入口待补。
- `ACTSPACE_SCRIPT_TEST_CONCURRENCY=3 VITEST_MAX_WORKERS=2 npm_config_workspace_concurrency=2 pnpm test` 退出 0。脚本和进程 399 通过、0 失败、1 跳过。包测试通过。cordis-adapter、client、engine-driver、sandbox-nono、desktop 各跳过 1、1、4、8、5 项。见 `v2-b-root3.log`。
- `pnpm build && pnpm test:agent-host:process` 70 通过、0 失败、1 跳过。见 `v2-b-build6.log`。B 仍等独立验收。

### 步骤 5　2026-12-12 23:33　C 完成四处界面（`b920bbab`）

改动在 `apps/desktop/src/renderer` 的 Space 面板、托盘、成员设置、接口、模拟数据和测试。见 `v2-c-report.md`、`v2-c-verify.md`。执行者跑 `pnpm --filter @actspace/desktop test`，3524 通过、5 跳过。

独立验收用 `pnpm --filter @actspace/desktop dev:renderer`，打开 `?mock=space` 的远程成员场景。Playwright 无头浏览器，1440 宽浅色和深色。480 宽只看空面板和托盘。未用 Computer Use，未启动 Electron。以下截图在 `verify-v2c/`，原图未入库。

| 验收点 | 模拟结果 | 操作和依据 |
| --- | --- | --- |
| 按地址开面板 | 通过 | 打开远程成员，核对对话和工作目录。测试另断言投影使用服务号与会话号。见 `light-1-ev2.png` |
| 首次调用前留空 | 通过 | 打开未调用成员，无消息和输入框。测试断言不建会话，覆盖先发文件。另看离线头部。见 `light-2-inspect-empty.png`、`dark-4-ev-offline.png` |
| 远程审批托盘 | 通过 | 有会话建议才可授会话许可。请求完全权限后，菜单按受限收据更新。旧版本不覆盖。见 `light-7-perm-before.png`、`light-7-perm-after.png`、`dark-9-narrow-tray.png` |
| 默认成员开关 | 通过 | 打开成员设置，仅服务器的 `agt_main` 有开关。见 `dark-8-settings-members.png` |

独立验收跑远程成员 13 项、Space 535 项、相关测试 93 项。桥检查 1020 个文件，IPC 检查 227 个通道，令牌和主题检查通过。随后执行者删除空面板说明，修正服务名和模拟成员身份，补离线读取及权限提交测试。定向重跑 36 文件 497 项通过，含远程成员 14 项。两份桌面类型检查和四项界面检查通过。模拟服务按 PID 结束。

## 遇到的问题

- 旧名册夹具、插件副本依赖和 SQLite 静态导入阻断测试。B 迁移场景，拆出连接服务键，更新共享模块清单。另修 Host 交接读锁竞态。只有记录不存在且复核锁目录已消失才当作释放。
- 群发归档恢复一度重复叫醒。现按批次记已唤醒的收件箱。审批待答记录补刷盘并调整恢复次序。见 `v2-b-resume.log`、`v2-b-resume2.log`、`v2-b-approval.md`。
- 首次整仓有启动超时等失败。第二次脚本仍有 6 项失败。A 新增历史代次后，双进程转发夹具缺字段。重新构建，补夹具和三路透传断言。错开构建，降低并发，保留原超时和断言。最终结果见步骤 4。

## 跳过或推迟的事项

- B 等独立验收。B、C 尚未在真实 Electron 合验。未验真实转发、收据、远程读失败、重连、多设备同时答和多实例开关。受限收据的反馈被另一条模拟消息遮住，只核对了 DOM。480 宽未打开另外两个远程标签。
- 资料库按服务号只匹配默认实例。各实例的模型仍取主机描述的默认模型。
- 未提供专用 16 MiB 内存盘，上传磁盘满用例跳过。最终文件落地和交付收据之间没有跨文件原子事务。未做该窗口的断电实验。未连真实服务器或模型。

## 待用户确认

1. V2-04 的「加入前说明」放在哪里。编排者裁定本轮不加契约和界面。`userForwarding` 只供服务内部预检。反向只开调用时可以加入并执行。服务记录限制，查看过程和代答返回 `FORBIDDEN`。见 `v2-b-reverse.log`。
2. 首次调用前的空面板是否提供输入框。当前只能看成员资料，不能在这里发起第一次调用。

## 夜间模式补充记录

- 编排者批准 A 补契约、B 删除共享包中的旧代理声明和对应断言。主会话统一合入。未操作用户数据。
- 服务用不同的临时目录和回环端口。只中止本次启动的进程。全仓命令持 `tmp/service-boundary/build.lock` 串行执行。真实窗口合验遵守 V1 步骤 13 的启动和退出规则。
