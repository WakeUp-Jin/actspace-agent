## [2026-12-25 11:12] | Task: 修复 Space 协调者运行中无法追问

### Execution Context

- Agent：Space 消息队列修复；模型：运行时默认；Runtime：ActSpace。

### 用户诉求

协调 Agent 刚启动或正在工作时仍能追问，消息依次排队，需要时用回车引导。

### 改动与动机

- `apps/desktop/src/renderer/App.tsx` 原有队列控制依赖主栏会话。抽为 `components/composer/use-message-queue.ts`，按输入框所属会话读取、刷新并操作 Host 任务，不另建发送队列。
- `components/space/session/SpaceDock.tsx` 之前没传队列，运行时 Composer 因此锁住输入。接上队列后，浏览器又复现主栏停在不可用的远端 Host 会导致本机协调者仍发不出。只对本机协调者使用本机目标，归档仍只读。`session/message-queue.ts` 标出服务来信，协调页不把来信当作用户排队消息。
- `components/Composer.tsx`、`components/composer/use-composer-keyboard.ts` 和 `MessageQueueTray.tsx`：有内容时照常发送；协调者空输入回车触发队首引导，在下一步读取，不取消当前工具。保持换行、输入法、停止及失败恢复，按钮提示快捷键。同步输入框与 Space 规范、发布记录。

### 验证与未验证项

- `test/space-coordinator-queue.test.tsx` 先复现输入禁用和错误继承远端目标，修复后连同普通队列、停止、消息投影、远端等 11 文件 250 项通过。Agent Service 账本与调度 64 项、Agent Loop 引导 11 项通过。
- Chrome 真实 renderer + Space mock（模拟任务提交、队列快照和轮次交替）：首条回执前继续提交、两条排队、空输入引导首条、切 Space 隔离和返回恢复、下一轮再次引导绑定新运行。站点测试 59 项及检查、构建、字体检查通过。
- 未覆盖真实 Electron、真实模型与远端 Host 联合验收，未跑全仓测试。没有修改 Host、IPC 或成员信箱调度。
