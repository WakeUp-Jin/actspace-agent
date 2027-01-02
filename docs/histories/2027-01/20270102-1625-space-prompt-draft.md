## [2027-01-02 16:25] | Task: 在 Space 里把已发提问放回输入框

### 🤖 Execution Context

- **Agent ID** `Space 对话与输入`
- **Base Model** GPT-6.3 Astra
- **Runtime** ActSpace

### 📥 User Query

> Space 里的提问发出后无法编辑，希望能带着原图回到输入框修改后再发。

### 🛠 Changes Overview

- 已落盘的用户提问下方提供常显的「放回输入框」。支持点击和键盘激活，正文仍可拖选，图片仍可预览。协调者运行中可以继续输入，归档、远端和外部引擎会话及运行中的成员会话不提供此操作。
- 取当前会话任务快照里的原文、附件和批注，旧消息回退到消息内容。按会话读取图片，无法读取时提示重新添加。回填时合并已有草稿及等待期间的输入，切换会话或失去输入权限后丢弃未完成的读取。未接入批注编辑上下文时，草稿批注可查看和清空。
- 增加 App 与组件回归，核实回填不会发消息或操作任务队列，手动提交沿用普通新消息发送。同步消息区和 Space 规范、使用说明与发布记录。

### 🧠 Design Intent (Why)

普通会话的提问编辑会回退本会话历史，Space 的看板、成员会话和已执行任务各自保留。使用新草稿可以保留这段协作记录，并让用户决定何时发送。

### Unverified & Leftovers（未验证与遗留）

- 旧实现上 5 个入口用例均因找不到按钮而失败。修复后 10 个相关测试文件共 97 项通过，其中新增 8 项。隔离 Chromium 的桌面 renderer 使用模拟的已停止回合、运行中成员和图片，检查 1320px 与 480px 浅深色界面、键盘与鼠标、选区、焦点、草稿、附件、批注及新按钮的 axe 规则。
- 联合验收时，离线 4 项和尾部加载 12 项在挂载正文时因模拟运行时缺少队列而失败。生产入口始终提供任务队列。给这两组和远程成员模拟补齐同一类型的队列，各文件独立实例，保留原断言。远程成员的投影替身未挂载正文，原有 20 项在补修前已通过。串行复测 9 个相关文件 90 项通过，扩大到 Space 和共享夹具使用方后 56 个文件 737 项通过。桌面端类型、lint、守卫数据、性能守卫、规模与高频路径检查通过。
- 桌面交互验收在 Electron 与本地 Host 确认手动新发、图片与文本附件内容、批注和已有队列不变。缺图时提示重新添加，缺失非图片附件的本地缓存时发送会保留草稿，但通用错误没有指出文件名。未覆盖真实模型回复，未运行全仓测试。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{SpaceStream,SpaceSessionView,SpaceDock}.tsx`
- `apps/desktop/src/renderer/components/space/session/use-restore-space-prompt.ts`
- `apps/desktop/src/renderer/components/composer/ResponseAnnotationPill.tsx`
- `apps/desktop/src/renderer/test/space-{prompt-draft,session-offline,session-tail,remote-member}.test.tsx`、`apps/desktop/src/renderer/test/space-panel-fixtures.ts`
- `docs/design-docs/frontend/front-中间消息区规范.md`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `apps/site/src/content/docs/space.md`、`docs/releases/feature-release-notes.md`
