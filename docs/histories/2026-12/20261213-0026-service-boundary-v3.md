## [2026-12-13 00:26] | Task: 服务边界 V3 固定借用工具和执行前复核

### 🤖 Execution Context

- **Agent ID**　V3 A 实现，独立验收者复核，编排方合入。
- **Base Model**　Codex `gpt-6.3-astra`。执行者 high，独立复验 xhigh。
- **Runtime**　macOS，独立回环 CLI 服务、模拟模型、受控时钟和临时存储。

### 📥 User Query

> 用一个固定工具借另一台服务的能力。核对批准的动作与实际执行一致。断线按原号取回，统计保留实际来源。

### 🛠 Changes Overview

- **实现**　`16cbbcc3` 把逐工具代理换成 `remote_hand`。复用 V2 双向连接、权限上限和默认成员绑定。出借方核对判断编号、完整动作摘要和决定。按调用号读结果，按字节分段读大输出。`dd6feacb` 同步包地图和动态工具举例。
- **修复一**　`33e29d1d` 分开读清单和发布通知。先匹配短标识。保护未到期的判断。详情截短前保留本地解析的来源。工具名登记和调用共用 128 字符上限。内存审批请求增加 `handCommand`。
- **修复二**　`37e03bf9` 在有人读过中间版时通知最终清单。满额回收时，`ask` 身份保留到签发后 6 小时。判断编号和人工答复各自仍限 3 小时。另修[窗口首验](20261213-0312-service-boundary-window.md)发现的预览、来源和审批投影问题。
- **修复三**　`e8bd0108` 读取期间收到通知就丢弃旧清单并重读。反向先监听。出借端按版本发布，复查失败自动重试。审批理由、拒绝文字、路径、脚本和建议标签统一脱敏。范围需遮盖时只给单次许可。每个手会话和每个配对各限 2000 个待提交判断，全服务 4000 个。

- **修复四**　`c17680ea` 让出借端审批日志复用判断时的脱敏规则。反向清单在读取期间合并通知。
- **修复五**　`e4ecd9a5` 遮盖动态 JSON 键、详情标签、附件标签和错误路径。重名时保留每项值。反向清单补读失败后自动重试。

### 🧠 Design Intent (Why)

工具上线下线只改变目录。等待审批时工具可能换版，重连后也可能收到旧清单。执行前复核能阻止旧答复放行新动作。保留过期判断的身份，使按时给出的答复在动作相同时仍可复用。

### Unverified & Leftovers（未验证与遗留）

- 首验 21/25。二验新增两项，三验新增三项。原始消息参数留待确认。四验退回出借端审批日志。五验原四个探针通过，测试工具又复现两项公共层问题。内置 Bash 和读文件对照未复现。
- **六验通过**　两项必改、反向清单恢复及相邻回归通过。包内 308 项、双服务 4/4。本机结果也受公共层脱敏影响，待用户确认。本机 `tool/call` 仍记录原始参数。
- 修复三自测原探针 8/9。`waiting`、另测的 `isolation` 和 `capacity` 沿用旧容量，三条断言均失败。新额度对照 4/4。手服务、固定工具、连接、工具运行时各通过 49、41、38、112 项。主进程 6/6，双服务 4/4。
- 完全同号的旧审批清理可能中止新执行。断线时未送达的取消会占用名额。未实等 6 小时，未测跨机时钟偏差、真实服务器和真实模型。窗口首轮借手 6/9，[第六轮窄复验通过](20261213-0312-service-boundary-window.md)。
- **待用户确认**　人工和模型共用脱敏的 Bash 预览，最多 4096 个 UTF-16 单元，含截断标记。格式识别不能覆盖任意文本。本人客户端仍能收到 `assistant/message` 原始参数。权限建议、判断保留期和配对额度见[执行记录](../../exec-runs/20261212-service-boundary-v3/execution-process.md)。

### 📁 Files Modified

- `packages/hand/tool-remote-hand/src/actions.ts`、`packages/hand/hand-service/src/evaluation.ts`、`packages/hand/hand-service/src/service.ts`
- `packages/connections/connections/src/hand-directory.ts`、`packages/connections/connections/src/peers.ts`、`packages/util/shared/src/runtime-v2/permission.ts`
- `packages/hand/hand-service/src/journal.ts`、`packages/core/tool-runtime/src/redaction.ts`、`packages/core/tool-runtime/src/prepared-execution.ts`、`packages/stats/stats-read-model`、`scripts/test/fixtures/v3-hand.mjs`
