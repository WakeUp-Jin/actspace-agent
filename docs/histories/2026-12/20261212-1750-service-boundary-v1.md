## [2026-12-12 17:50] | Task: 服务边界 V1 独立服务与桌面主进程切换

### 🤖 Execution Context

- **Agent ID**　Codex 执行 A 至 E，编排方合入，Codex 汇总文档
- **Base Model**　执行用 `gpt-6.3-astra`、`high`。独立复验用 Codex、`xhigh`。原生窗口验收用 `gpt-6.1-sol`。
- **Runtime**　macOS 本机，隔离数据目录、CLI 子进程、回环 WebSocket、模拟模型和本分支 Electron 临时副本

### 📥 User Query

> 让 Mac 与服务器共用独立服务和一套协议。服务管理实例、模型、密钥、插件与恢复。保持渲染进程接口，服务侧完成并独立复验后再切换桌面主进程。

### 🛠 Changes Overview

**范围**　共享协议、独立服务、CLI、桌面主进程、领域插件、安装和打包。A 提交 `5ee4aaa3`、`7aeaff9f`。B、C、D 首轮 `5b88ed5c` 和第二轮 `f9cc7c13` 均未通过独立验收。第三轮修复合入 `f6a36747`。E 在 `b6f91e7f` 完成主进程切换。

- **A 共享契约**　`actspace-host/2` 用程序版本和实际能力握手。首轮独立复验发现六处缺口，第二轮补了附件重发、菜单文件操作、大 Markdown、来访实例、能力投影和 Desk 回执校验。最终 213 个方法，226 个桥成员逐项定去向。
- **B 启动和设置**　区分手动、systemd 和桌面子进程。按真实目录互斥，先装认证和恢复控制，业务启动失败仍能管理。设置和凭证分文件，由同一插件按版本写入。CLI、安装和模型连接不再从环境读取密钥。HostClient 校验握手、事件来源和代次。
- **C 实例和重启**　内置 `agt_main` 对应官方 `main`。会话、实例、服务依次选模型，三条用途路由同步切换。启动时统一恢复普通和 Space 会话。按中断轮次安排队首先续，保留暂停和停止意图，作废未决审批。加入坏尾行修复、写锁身份核对和后台命令执行前登记。远端代理先查原提交号。
- **D 协议实现**　各 Host 独立登记，调用期间保留会话组合。工作区、Git、审查、浏览器桥、Skill、Python、连接、语音等能力移入服务。按会话选 Space 工具，按当前任务保存回程。每个下游独立观察，保留来源游标。

**第二轮修复**

- **B**　订阅和连接原先可能先换密钥。现在 `commitDomain` 在同一写队列验版本，一次发布配置、密钥引用和版本。回退保存独立快照。导入失败仍能恢复。清理失败保留目录锁。握手传实际构建版本，配对使用实际端口。移除运行时和插件管理器的启动迁移。
- **C**　停止可等待，落盘失败传回调用方。停止后重连不补交。原任务和插入都固定编号和原文。按持久化绑定核对来访成员。开跑只写完部分事件也保留输入和续跑次数。恢复通知不解暂停。修尾行先同步备份，替换前复核摘要和锁。活 PID 只有证实启动更晚才可能是复用。统一模型安装键和默认值，删交付、权限和头像回填。
- **D**　`createHostRpc` 装配 9 个全局插件。接手 37 项，补齐 13 个已有方法的处理器。按目标会话核对能力。统一参数和工作区校验。业务就绪后再接浏览器和手的索引。重同步保留来源游标，客户端先撤旧代，撤订失败重试。领域实际写入进版本队列，删除订阅迁移。

**第三轮修复和旧宿主退役**

- **B**　删除 Space 时一起发布订阅、渠道和密钥引用。游标独立存储，空闲轮询不换版。系统提示词保存失败还原正文。先查配对入口，再核对端点签码。启动和清理同时失败时保留锁，不进恢复态。CLI 从随包清单读版本。补服务取用、独立管理入口和附件分叉。
- **C**　停止或取消时同批撤掉未领的续跑通知。取得资源前停止也核对远端。首发前离线，重连后按原号只交一次。统一设置和名册的写入顺序。清默认后不再公布可运行。创建和提交共用引擎准入。中断和最终结果分开通知。三次续跑后远端已暂停，代理不再等待第四次。
- **D**　搜索只走全文查询，稳定分页，排除内部手会话。按来源隔离等待快照的事件。同步撤订失败也重试。自进化设置与版本一起发布。插件启停先保存目标和版本，编辑结果不明时留待恢复。获准给 `sessions.panel` 加 `childFacts`，一次返回子智能体的模型、用量和活动。
- 删除 `packages/host/desktop-app`、对应的 Runtime Profile 和 CLI 禁用项。

**E 桌面切换**

主进程用 Electron 内置 Node 和 IPC 拉起服务。启动令牌只走 IPC。核对进程和数据根后，经回环调用 `auth.local`。本机和远端共用 `DesktopRpc`。删除进程内内核、旧连接注册表、模型写入链和凭证存储。原生对话框、更新、快捷键和窗口留在桌面。服务受阻可停用问题插件或回退后重启。

桌面只存 7 个客户端设置字段。图片按 256 KiB 分块读取，校验每块和整体。服务和应用退出从同一起点算 15 秒和 35 秒。渲染进程未改。切换时 Web 更新 6 个测试文件。同步插件参考、[服务边界 V1 总览及四篇专题](../../design-docs/架构优化/服务边界-V1-01-总览.md)、[Host 部署指南](../../design-docs/agent-plugin-runtime/agent-host-guide.md)、计划和执行记录。

**第四至六轮修复**

- `65601646` 合入 B、C、D 第四轮和 E 第二轮。B 删除 Space 时先退出两个写队列再等回执。发布后清理失败不恢复旧订阅。C 按任务撤信、确认远端停止。普通失败后新结果可唤醒协调者。D 给等待快照的每路订阅预留容量，修复长名插件启停。E 修正本机搜索、翻页、离线读取、全文复制、模式冲突和撤订。
- `0a818abe` 合入 B、C 第五轮。B 不再因发布后的清理报错而让调用方重复创建订阅。C 让信箱和日志按同一顺序选信。
- `e4da3879` 合入 C 第六轮和 E 第三至五轮。取消只写完操作开始就中断，重开会补撤本链未读通知。临时观察按实际连接释放。编辑重发可能让序号倒退，也可能保留原游标。服务持久化 `historyGeneration`，桌面按会话整代失效，拒收旧页。四项旧代理问题转入 [V2](20261212-2333-service-boundary-v2.md)。

### 🧠 Design Intent (Why)

同一服务可以既跑本机 Space，又接待来访成员。按整个服务选工具会把本机操作送往远端，按会话保存最后一次提交又会让排队任务覆盖当前任务。服务现在依据实际执行的任务选回程。重启时靠账本、日志和远端提交号判断下一步，避免重复执行、覆盖用户停止意图或重复统计输入。

### Unverified & Leftovers（未验证与遗留）

- **首轮验证**　A 第二轮 48 文件 497 项通过。B、C、D 首轮独立验收分别退回 10、10、7 项必改，各提 3 项建议。
- **第二轮执行者自测**　B 的 Host 178、CLI 44、发布脚本 8 项通过。进程 18 通过、1 跳过。C 的 12 包 851 项通过。D 的 Vitest 713 通过、4 跳过，另有 Node 联调 3 项通过。138 个方法名是静态核对，50 项另测装卸。B、C 两次全包分别 4618 和 4627 通过，各跳过 14 项。各组有重叠，不累加。
- **第二轮独立复验**　B、C、D 分别有 2、3、3 项只修了一部分。复验分别列出 4、7、6 项必改。执行者已在第三轮处理。
- **第三轮自测**　B 追加后 Host 190、CLI 52 项通过。B 的 Runtime 整包 322/331，超时文件单线程复跑 18/18。C 计划组 879 项通过，最终全包 4668 通过、14 跳过，含 Runtime 331 项。另做的测试文件严格类型检查仍有 42 条旧错误。D 追加面板前 Vitest 887、Node 17 项通过，追加后计划三包 190、57、17 项通过。
- **桌面切换时的整仓结果**　类型检查、构建通过。桌面 3485 通过、5 跳过。进程 34 通过、磁盘满跳过 1 项。全仓 `pnpm test` 失败。脚本 316 通过、11 失败、1 跳过。包测试 99 包通过、3 包失败。超时及文本包用例后续复跑通过。插件参考 6 处已更新。
- **后续复跑**　修正模块解析和清单依赖后，加载副本和损坏插件回退 3/3。Web 配对按 `LIMIT_EXCEEDED` 识别限速，176/176。V2 B 的包检查和全仓测试通过。
- **独立复验**　A 已通过。B 第五次、C 第六次、D 第四次通过。E 首验退回七项。旧代理重启丢整条回复转 V2。第四次复验发现跨页混入旧提问。第五轮自测定向 63/63，跨页 16/16，组合 147/147。
- **E 收尾**　第五次复验原五项通过。首次读到历史代次却误撤在途面板请求。`1e08dcca` 区分首次读取和真正换代。第六次窄复验通过。未复验系统剪贴板。分支检查见[全量检查历史](20261213-0508-service-boundary-ci.md)。
- **隔离事故**　首次独立验收退出后，Computer Use 再查窗口触发系统重开。分支应用访问了真实数据目录并创建文件和目录。验收人终止该进程，未检查或处置真实数据，交所有者处理。此后只用脚本隔离启动，每次操作前核对 PID，退出后只查进程。
- **窗口和签名**　执行者自测时，原生 Computer Use 在本分支临时 ad-hoc 副本验证握手、拒绝审批、流式刷新恢复、工具写入和退出无残留。CDP 另验名册、设置、服务重启、旧代理和 25 MiB 图片。最终应用深度严格验签通过，包内 Node 服务 3/3、转发 2/2。卡死测试子进程 15015 毫秒退出，外层回调 35002 毫秒，未调用真实 `app.exit`。
- **遗留**　未安装最终 DMG，未验 Developer ID 加固、公证、真实语音播放和全部旧领域断言的等价性。未验真实断电、专用小磁盘或真实插件部署中途强杀。文件还原也失败时需从备份恢复。目录同步未确认时可能留下无引用密钥。快照前断开的订阅仍可能等上游答复才归还名额。未在真实套接字上压满缓冲。
- **复验范围外**　提示词两次替换间中止可能留下新正文和旧版本。提交期间可能读到随后撤回的正文。名册混合更新、桌面与服务混合保存遇到写入失败都可能只完成一部分。
- **进程和远端**　macOS 秒级启动时间无法识别同秒 PID 复用。写锁拒绝接管。无法确认的后台登记只供排查。远端停止未确认时返回失败，留待重连核对。未验真实双机和多设备全链路。
- **真实环境**　Node 父进程和临时部署仅覆盖本机。未实装 systemd、SSH 或连接真实模型与外部引擎。原生 Seatbelt、Linux、Windows 的进程清理需复验，见[后台任务遗留](../../exec-plans/tech-debt-tracker.md#子智能体与后台任务遗留)。
- **待确认**　手工添加的文本模型在工具能力未知时仍可选、保留未知，待用户确认。所有者已指定本轮只验 ad-hoc 签名。

### 📁 Files Modified

- `packages/im/subscription/src/service.ts`、`packages/core/agent-service/src/restart.ts`、`packages/core/agent-service/src/restart-candidates.ts`、`packages/connections/connections/src/forward.ts`
- `apps/desktop/src/main/remote-hosts/session-cache.ts`、`apps/desktop/src/main/test/session-cache.test.ts`、`scripts/test/subscription-publication.test.mjs`
- `apps/desktop/src/main/service.ts`、`apps/desktop/src/main/main-lifecycle.ts`、`apps/desktop/src/main/remote-hosts/`、`apps/desktop/src/main/ipc/`
- `apps/desktop/src/main/client-settings.ts`、`apps/desktop/src/main/transfers.ts`、`apps/desktop/src/main/speech-playback.ts`
- `scripts/test/desktop-forwarding.test.mjs`、`scripts/test/service-domains.test.mjs`、`packages/core/runtime`、`packages/host/desktop-app`（删除）

- `packages/util/shared/src/host-protocol/index.ts`、`packages/util/shared/src/desktop-bridge/routes.ts`
- `apps/cli/src/runtime-v2/host-command.ts`、`apps/cli/src/runtime-v2/host.ts`、`scripts/agent-cli/install.sh`
- `packages/host/agent-host/src/rpc.ts`、`packages/host/agent-host/src/plugins/`、`packages/host/agent-host/src/desk.ts`、`packages/client/client/src/host/client.ts`
- `packages/settings/settings/src/store.ts`、`packages/host/agent-host/src/node-ports/model-router.ts`、`packages/space/roster/src/service.ts`
- `packages/core/agent-service/src/task-ledger.ts`、`packages/session/session-persistence/src/recovery.ts`、`packages/session/session-persistence-jsonl/src/writer-lease.ts`
- `packages/connections/host-methods`、`packages/connections/connections`、`packages/workspace/workspace`、`packages/space/tool-space`、`packages/server-agent/remote-runner`
