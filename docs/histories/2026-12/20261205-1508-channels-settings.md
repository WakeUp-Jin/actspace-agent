## [2026-12-05 15:08] | Task: 渠道挪到全局设置

### 🤖 Execution Context

- **Agent ID**: `channels-docs`
- **Base Model**: `Claude Sonnet 5.5`
- **Runtime**: `Claude Code`（编排模式下的文档包；后端和桌面端由其他子智能体完成）

### 📥 User Query

> 手动验收时添加飞书要起两次名字（订阅一个、账号一个），表单也太长。把飞书、邮件、GitHub 挪到全局设置「渠道」里接入一次，选默认 Space，并能按群 / 按仓库指定送到别的 Space；Space 的订阅页只管定时和 Webhook。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/subscription`、`@actspace/im-feishu`、`@actspace/im-email`、`@actspace/im-github`、`@actspace/tool-space`、`@actspace/desktop`、Space 设计文档。

**Key Actions:**

- **共享约定**（53e065b3）：`SourceAccount` 加默认 Space、`routes`、`filter`、`replyAllowed`；`SubscriptionRecord` 加 `managedBy`；来源字段表加 `advanced`、`channel`、`accountPresets`、`routeTargets`；订阅服务和桌面桥接换成 `listChannels`、`saveChannel`、`deleteChannel`、`routeTargets`。
- **后端**（aae262a1）：订阅模块实现渠道的保存、删除、列出和状态汇总；按渠道维护托管订阅，靠过滤条件把一条消息分到互不重叠的 Space（飞书用 `chats` 加 `excludeChats`，GitHub 按仓库）；保存、删除、`forgetSpace`、启动时都会重算；一次性迁移旧的渠道类订阅和待处理提议（账号保留，状态 `idle`）；Space 的 `create`、`update`、`delete` 拒绝渠道类来源和托管订阅，`propose` 拒绝渠道类来源。飞书新增 `routeTargets`（分页列出机器人所在的群，没权限时给清楚的错误）、`test` 带应用名和群数；邮件按邮箱后缀预填服务器；各包 README 和 `texts.ts` 同步。
- **桌面端**（04e9d470）：主进程接上渠道接口并补守卫；设置里「来源账号」改成「渠道」，有渠道列表页和接入 / 编辑页（默认只露必填项，高级设置收起，检查连接后列出群）；Space 订阅页分成「定时与 Webhook」和「接到这里的渠道」两组，后者只读并能跳到设置；订阅表单去掉账号字段；mock 和测试同步。
- **文档**：V1-06 订阅、V1-07 渠道、界面规范、接口与界面清单、前端验收文档的 mock 场景表、更新日志按新做法改写；V1-07 补「实现时定下的做法」（见下）。

### 🧠 Design Intent (Why)

用户只需要理解一件事：在设置里接入一次飞书，再选它的消息送到哪个 Space。订阅记录、事件流水、去重和回复都靠订阅编号工作，所以不动这一层，渠道在背后为每个目标 Space 维护托管订阅，用过滤条件分流，保证一条消息只进一个 Space。实现时定下的几处做法：

- `saveChannel` 按整张表单处理，`routes`、`filter` 不传就是清空，`replyAllowed` 不传按开，只有密钥不传表示保持原样。
- 自动名字的 `nameFrom` 字段名以 id 结尾（不分大小写）时取前 8 位，否则取全值。
- 默认 Space 的排除字段名是 `exclude` 加首字母大写的分流字段（飞书是 `excludeChats`）。
- 迁移标记 `channelsMigrated: true` 写在全局 `state.json`，`schemaVersion` 不变。
- `listChannels` 读取时现算状态：没有 `spaceId` 或 Space 不存在为 `idle`，默认 Space 已归档为 `space-archived`，来源插件没装载为 `error`，其余用账号上报的健康状况。

### 验证

- **包 A**：`@actspace/subscription`（62 个用例）、`@actspace/im-feishu`（22）、`@actspace/im-email`（19）、`@actspace/im-github`（15）、`@actspace/tool-space`（40）的测试和 typecheck 通过；`check:packages`、`check:hot-path-reads`、`check:scale-tests` 通过。
- **包 B**：`@actspace/desktop` typecheck 通过，测试 3756 个用例通过；`check:frontend-tokens`、`check:frontend-theme`、`check:ipc-channels`、`check:renderer-bridge` 通过；mock 截图浅色、深色各一套。

### CI 与实机验收

（主会话补）

### Unverified & Leftovers（未验证与遗留）

- **未验证**：真飞书收发、群列表、权限报错、回复，要用户手动测。
- **遗留**：邮件和 GitHub 接入页的说明文字是实现时照飞书的句式写的，待用户过目（文件 `apps/desktop/src/renderer/components/settings/channels/channel-copy.ts`）。

### 📁 Files Modified

- `packages/util/shared/src/space/subscription.ts`
- `packages/im/subscription/src/service.ts`
- `packages/im/im-feishu/src/service.ts`
- `packages/im/im-email/src/service.ts`
- `packages/im/im-github/src/service.ts`
- `packages/space/tool-space/src/texts.ts`
- `apps/desktop/src/main/space/space-ipc.ts`
- `apps/desktop/src/renderer/components/settings/channels/`
- `apps/desktop/src/renderer/components/space/settings/SubscriptionsSection.tsx`
- `docs/design-docs/多智能体协作/agent-space-V1-07-渠道.md`
- `docs/design-docs/多智能体协作/agent-space-V1-06-订阅.md`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/front-space-V1-接口与界面清单.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
