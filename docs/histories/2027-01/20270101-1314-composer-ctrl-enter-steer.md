## [2027-01-01 13:14] | Task: 运行中 Ctrl+Enter 发送当前草稿并在聊天中显示领取状态

### Execution Context

- **Agent ID**: 前端开发
- **Base Model**: GPT-6.3 Astra
- **Runtime**: ActSpace，开发与验收分开；前端开发（DeepSeek）协助执行本工作树的测试命令。

### User Query

> Agent 工作时，按 Ctrl+Enter 就能把当前草稿补充给它，能看出消息是否已发出。不要打断工具或另开并行回合，领取前可以撤回。

### Changes Overview

- 仅改桌面端 renderer。主会话和本机 Space 协调会话共用发送链路。普通 Enter、点击发送、空输入、输入法、Shift+Enter 和手动引导保留原行为。审批、压缩、停止等不能引导时保留草稿并提示。
- 用提交标识对应在途消息，用接纳回执的任务号和最新队列修订指定按键时的运行。只把快捷键提交的补充移到聊天流；指定成功才显示「已发送 · 等待 Agent 读取」，未读可撤回，确认领取后由普通用户消息接手。
- 更新输入框、会话数据流、Space 界面规范及发布记录。补主会话和协调会话的键盘、拒绝、未知回执、重复内容、撤回、切会话、刷新和乱序领取回归。

### Design Intent

- 问题出在非空 Ctrl+Enter 与普通 Enter 共用同一路径，且托盘没有区分提交与读取。不能以输入框清空或请求发出当作已经读取。提交和指定不是原子操作，若期间运行已变化，按最新快照处理已接纳任务，不重发、不改派给新运行。
- 显示来源随随机提交标识保留。领取事件和快照按会话、运行及任务号核对；恢复时用用户块的来源序号对齐原始消息标识，不依赖正文相同或队列位置。

### 独立验收后修正

- 撤回后从托盘再引导也记住目标运行，领取时先核对运行和提交身份再释放缓存。实时事件先到时移除同一任务的排队行；领取快照先到时，按上一份队列的顺序接管同批消息，不按任务接纳顺序插入。没有先前队列的冷启动由历史恢复顺序。
- 提交回执未知时，自动重试前再次核对原运行。若已失效，只按原提交标识查询。仍未确认就保留草稿、附件和原标识；用户原样重试时，把聊天中的在途消息绑定到实际复用的提交标识。
- 四类问题的持久回归在修正前有五项失败，修正后首轮 46 项通过。浏览器 mock 复测撤回再引导、过期运行、原样重试、整批领取和三条正常路径，核对了 DOM、队列和调用记录。真实 Host 与桌面重连仍需独立验收。

### 混合领取与普通提交重试

- 手动引导和快捷键补充按同一份领取前队列交接，未读的手动引导仍显示在托盘。测试覆盖两种顺序、实时事件先到零条到两条、迟到重复和无关排队任务。
- 普通发送回执未知后改用 `Ctrl+Enter`，保留幂等 UUID，用本次操作决定是否指定当前运行。未读气泡在切换会话后仍保留；冷启动后普通 UUID 已无来源信息，这一类已指定的未读消息回到可撤回的「下一步读取」区，不增设持久化标记。
- 两项问题在修前合计四个失败断言，修后首轮 36 项通过；浏览器 mock 复跑了普通 UUID 重试、混合领取、冷启动、附件及此前的七个场景。

### 验证与未覆盖

- 旧版 App 测试：Ctrl+Enter 提交一次、清空草稿，但在聊天里找不到「发送中」。修复后定向 Vitest、桌面类型、lint、前端及性能守卫通过。
- Chrome 中使用开发 renderer 的 Space 和主会话场景，测试专用 mock 控制工具与 Host 回执。已检查普通排队、工具运行中按键、未领取、领取单条、撤回和指定被拒，覆盖浅色、深色与 480px。未用真实 Electron、远端 Host 或模型实测；未在 Linux 做截图和启动预算基线对比。

### Files Modified

- `apps/desktop/src/renderer/App.tsx`、`components/Composer.tsx`、`components/composer/`、`components/conversation/InlineSteers.tsx`、`components/ConversationView.tsx`、`components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/session/` 下发送网关、队列、会话本地状态与消息合并，`apps/desktop/src/renderer/test/` 下对应回归。
- `docs/design-docs/frontend/`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md`、`docs/releases/feature-release-notes.md`
