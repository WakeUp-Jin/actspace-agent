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
- 附件读取完成后，再取当前会话的草稿批注。历史批注与草稿的 ID 或选段相同时只保留草稿里的版本，包括已经清空的评论。这样不会在合并或提交校验时由排在前面的旧评论覆盖最新输入。不同回复的相同位置各自保留，未冲突的历史批注仍排在前面。公共队列和 Host 校验规则不变。
- 首问与引导共用运行 ID。复用会话窗口的二分查找，按消息序号和运行 ID 找到用户消息的任务 ID。窗口缺失或找不到对应任务时只恢复点中的用户块。排除把原文解析为旧附件标记的情况，按附件 ID 保留同名图片，重复回填复用当前草稿里的图片预览。
- 放回按钮和输入框忽略 Enter 自动重复，避免焦点转移后误发或排队。合并批注去重后检查现有上限，超过 20 条则提示并保留整个草稿。
- 增加 App 与组件回归，核实回填不会发消息或操作任务队列，手动提交沿用普通新消息发送。同步消息区和 Space 规范、使用说明与发布记录。

### 🧠 Design Intent (Why)

普通会话的提问编辑会回退本会话历史，Space 的看板、成员会话和已执行任务各自保留。使用新草稿可以保留这段协作记录，并让用户决定何时发送。

### Unverified & Leftovers（未验证与遗留）

- 旧实现上 5 个入口用例均因找不到按钮而失败。修复后 10 个相关测试文件共 97 项通过，其中新增 8 项。隔离 Chromium 的桌面 renderer 使用模拟的已停止回合、运行中成员和图片，检查 1320px 与 480px 浅深色界面、键盘与鼠标、选区、焦点、草稿、附件、批注及新按钮的 axe 规则。
- 联合验收时，离线 4 项和尾部加载 12 项在挂载正文时因模拟运行时缺少队列而失败。生产入口始终提供任务队列。给这两组和远程成员模拟补齐同一类型的队列，各文件独立实例，保留原断言。远程成员的投影替身未挂载正文，原有 20 项在补修前已通过。串行复测 9 个相关文件 90 项通过，扩大到 Space 和共享夹具使用方后 56 个文件 737 项通过。桌面端类型、lint、守卫数据、性能守卫、规模与高频路径检查通过。
- 与选区引用联合验收时发现旧评论会覆盖新评论。先在原实现上复现同段先批注、读图期间批注、再次回填前改写或清空评论，以及仅 ID 相同的 5 项失败。另覆盖同一选段已有无评论新批注的情况。测试在独立会话写入草稿，核对 App 草稿弹层、手动发送的提交参数及真实 `validateRunReferences` 的结果。修复后回填专项 14 项通过，串行扩大至 Space、普通提问、批注和队列共 67 个文件 819 项通过。联合版本的鼠标选段与编辑仍由集成验收复核。
- 提交前补测，原版本 14 项通过，新增 7 项失败。覆盖同轮补充、相同正文和同名图、正文像旧附件标记、运行中和停止时长按 Enter、补粘贴图片以及合并出 21 条批注。补修后再验证窗口淘汰、按钮重复按键、恰好 20 条批注和重复回填同一图片。回填专项 22 项通过，连同输入框、引导、普通提问、消息合并与草稿恢复共 8 个文件 219 项通过。桌面类型检查和仓库 lint 通过。以上是模拟桥接的桌面端回归，补修后的独立桌面和联合验收另行核对。
- 此前桌面交互验收在 Electron 与本地 Host 确认手动新发、图片与文本附件内容、批注和已有队列不变。缺图时提示重新添加，缺失非图片附件的本地缓存时发送会保留草稿，但通用错误没有指出文件名。未覆盖真实模型回复，未运行全仓测试。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{SpaceStream,SpaceSessionView,SpaceDock}.tsx`
- `apps/desktop/src/renderer/components/space/session/use-restore-space-prompt.ts`
- `apps/desktop/src/renderer/components/composer/ResponseAnnotationPill.tsx`、`ComposerAttachments.tsx`、`use-composer-keyboard.ts`
- `apps/desktop/src/renderer/components/conversation/turn-prompt-draft.ts`、`apps/desktop/src/renderer/session/transcript.ts`
- `docs/design-docs/frontend/front-聊天输入框规范.md`
- `apps/desktop/src/renderer/test/space-{prompt-draft,session-offline,session-tail,remote-member}.test.tsx`、`apps/desktop/src/renderer/test/space-panel-fixtures.ts`
- `docs/design-docs/frontend/front-中间消息区规范.md`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `apps/site/src/content/docs/space.md`、`docs/releases/feature-release-notes.md`
