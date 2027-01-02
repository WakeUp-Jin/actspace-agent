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
- 此次未通过真实 Electron、Host 或模型执行端到端发送。非图片附件按原会话内的 ID 复用，文件可用性沿用发送时的检查。未运行全仓测试。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{SpaceStream,SpaceSessionView,SpaceDock}.tsx`
- `apps/desktop/src/renderer/components/space/session/use-restore-space-prompt.ts`
- `apps/desktop/src/renderer/components/composer/ResponseAnnotationPill.tsx`
- `apps/desktop/src/renderer/test/space-prompt-draft.test.tsx`
- `docs/design-docs/frontend/front-中间消息区规范.md`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `apps/site/src/content/docs/space.md`、`docs/releases/feature-release-notes.md`
