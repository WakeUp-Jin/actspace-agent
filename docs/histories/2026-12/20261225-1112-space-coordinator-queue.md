## [2026-12-25 11:12] | Task: 修复 Space 协调者运行中无法追问

### Execution Context

- Agent：Space 消息队列修复；模型：运行时默认；Runtime：ActSpace。

### 用户诉求

协调 Agent 刚启动或正在工作时仍能追问，消息依次排队，需要时用回车引导。

### 改动与动机

- `apps/desktop/src/renderer/App.tsx` 原有队列控制依赖主栏会话。抽为 `components/composer/use-message-queue.ts`，按输入框所属会话读取、刷新并操作 Host 任务，Host 继续调度已接纳的消息。
- `components/space/session/SpaceDock.tsx` 之前没传队列，运行时 Composer 因此锁住输入。接上队列后，浏览器又复现主栏停在不可用的远端 Host 会导致本机协调者仍发不出。只对本机协调者使用本机目标，归档仍只读。`session/message-queue.ts` 标出服务来信，协调页不把来信当作用户排队消息。
- `components/Composer.tsx`、`components/composer/use-composer-keyboard.ts` 和 `MessageQueueTray.tsx`：有内容时照常发送；协调者空输入回车触发队首引导，在下一步读取，不取消当前工具。保持换行、输入法、停止及失败恢复，按钮提示快捷键。同步输入框与 Space 规范、发布记录。

### 连续发送与迟到回执

- Codex 在初版上复现两处问题。首条附件配置还在等待时，第二条已进入配置。首条回执迟到时，第二条抢先提交并覆盖待确认记录，首条拒绝还会覆盖输入框里的新草稿和附件。
- 在 `session/coordinator-submissions.ts` 按协调会话串行提交至收到回执，`CoordinatorSubmissions.tsx` 分行显示等待和失败的内容。保留各自的附件、模型与技能选项，仅在用户点编辑且输入为空时回填。普通会话、远端成员及旧提问重发不走此入口。
- `session/session-gateway.ts` 只清除当前标识的待确认记录。主进程对完整请求去重，结果未知时核对必须保留提交标识与原运行标识。等待超时不放行后项。重开测试曾只找回首条，现由 `pending-submission.ts` 保存已点发送的待提交项，沿用 7 天清理策略，重开后由用户确认再继续。

### 验证与未验证项

- 续修前 `space-submissions.test.tsx` 的乱序、迟到拒绝、未知结果、带附件配置阻塞等 5 项先失败。修复后补了编辑取回、重开恢复、超时与过期清理。桌面定向 16 文件 318 项通过。
- 续修通过 Playwright 在隔离 Chrome 中运行 Space renderer mock，900px 浅色和 480px 深色均验证首条未确认、后项等待、手动核对请求一致和新草稿不变。Computer Use 浏览器服务不可用，未覆盖真实 Electron、真实模型、跨进程多窗口并发及远端 Host 联调。


- `test/space-coordinator-queue.test.tsx` 先复现输入禁用和错误继承远端目标，修复后连同普通队列、停止、消息投影、远端等 11 文件 250 项通过。Agent Service 账本与调度 64 项、Agent Loop 引导 11 项通过。
- Chrome 真实 renderer + Space mock（模拟任务提交、队列快照和轮次交替）：首条回执前继续提交、两条排队、空输入引导首条、切 Space 隔离和返回恢复、下一轮再次引导绑定新运行。站点测试 59 项及检查、构建、字体检查通过。
- 未覆盖真实 Electron、真实模型与远端 Host 联合验收，未跑全仓测试。没有修改 Host、IPC 或成员信箱调度。
