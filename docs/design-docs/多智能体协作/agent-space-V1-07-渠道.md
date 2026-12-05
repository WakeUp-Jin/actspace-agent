# Space V1-07：渠道

规定飞书、邮件、GitHub 这类有账号的来源怎么从 Space 里挪到全局设置，成为「渠道」：接入一次，再选消息送到哪个 Space。

> 状态：**设计已确认，已实现**（2026-12-05 写，实现记录见 [history](../../histories/2026-12/20261205-1508-channels-settings.md)）。起因是手动验收时添加飞书要起两次名字（订阅一个、账号一个），表单也太长。讨论结论和细节都已由用户确认，视觉以 [channels-settings-demo.html](channels-settings-demo.html) 为准。本文改写了 [V1-06 订阅](agent-space-V1-06-订阅.md) 第 4、9 节的部分做法，以及 [界面规范](front-space-V1-界面规范.md) 第 11、11.1、16 节。实现后这三处要同步改。

## 1. 目标

1. 用户只需要理解一件事：**在设置里接入一次飞书，再选它的消息送到哪个 Space。**不再有「订阅名」「来源账号」两个名字，也不用弹窗。
2. 接入页默认只露出必须填的内容（飞书只有 App ID、App Secret、送到哪个 Space），其余的收进「高级设置」。
3. 一条外部消息只进一个 Space，不会两个协调 Agent 同时回复。
4. 定时和 Webhook 是某个 Space 自己的事，仍在 Space 里建，做法不变。

## 2. 两类来源

| 类型 | 来源 | 判断方法 | 在哪管理 |
| --- | --- | --- | --- |
| **渠道** | 飞书、邮件、GitHub | 来源的账号字段表不空（`configSchema.account.length > 0`），和现在「来源账号」页的判断一样，不新增标记 | 全局设置「渠道」页 |
| **触发器** | 定时、Webhook | 没有账号 | Space 设置「订阅」页，和现在一样 |

渠道就是现在的「来源账号」加上「送到哪个 Space」和这个渠道的过滤条件。账号和渠道是一一对应的，界面上只叫「渠道」。

## 3. 已定的规则

| 编号 | 规则 |
| --- | --- |
| C1 | 渠道在全局设置里接入和修改。Space 设置里只能看，不能改 |
| C2 | 每个渠道必须选一个**默认 Space**：私聊、没单独指定的群、没单独指定的仓库，都进这里 |
| C3 | 飞书可以**按群指定**、GitHub 可以**按仓库指定**送到别的 Space。邮件只有默认 Space，不按发件人分 |
| C4 | 一条消息只进一个 Space。按群、按仓库指定的优先，其余进默认 Space |
| C5 | 「允许回复」跟着渠道走，**默认打开**，收进高级设置 |
| C6 | 名字自动取，格式「{来源名} · {标识}」：飞书取 App ID 前 8 位，邮件取邮箱地址，GitHub 取用户名。可以在高级设置里改 |
| C7 | 界面上一种渠道只接一个。后端仍支持同一种来源有多个账号，旧数据里已有的多个账号照常各显示一行 |
| C8 | 飞书的「按群指定」不让用户手填群 ID，直接列出机器人所在的群（显示群名） |
| C9 | 邮件的 IMAP、SMTP 按邮箱后缀自动填好，收进高级设置；没认出后缀时自动展开高级设置，让用户填 |
| C10 | 协调 Agent 只能提议定时和 Webhook。想接渠道时，只能请用户去「设置 › 渠道」 |
| C11 | 全局设置导航里的「来源账号」改名为「渠道」，位置不变 |

## 4. 数据

### 4.1 渠道记录

在现有的来源账号记录（`SourceAccount`，存在 `plugins/subscription/state.json`）上加四个字段：

| 字段 | 含义 |
| --- | --- |
| `spaceId?` | 默认 Space。没有就是「还没选」，渠道不收消息 |
| `routes` | 按群、按仓库指定：`{ 群 ID 或 owner/repo: spaceId }`。默认 `{}` |
| `filter` | 渠道自己的过滤条件，就是这个来源原来订阅表单里的字段（飞书的限定发送人，邮件的发信人白名单，GitHub 的仓库、事件、只收 @ 我的、限定发送人），但不含用来分流的那一项（飞书的 `chats`） |
| `replyAllowed` | 允不允许协调 Agent 回复，默认 `true` |

`name` 在保存时可以不给，不给就按 C6 自动生成并存下来。之后 App ID、邮箱这些标识再改，名字不跟着变。

**实现时定下的做法**（2026-12-05）：

- `saveChannel` 按整张表单处理：`routes`、`filter` 不传就是清空，`replyAllowed` 不传按开，只有密钥不传表示保持原样。
- 自动名字的 `nameFrom` 字段名以 id 结尾（不分大小写）时取前 8 位，否则取全值。
- 默认 Space 那条托管订阅的排除字段名是 `exclude` 加首字母大写的分流字段，飞书得到 `excludeChats`。
- 迁移标记 `channelsMigrated: true` 写在全局 `plugins/subscription/state.json`，`schemaVersion` 不变。
- `listChannels` 读取时现算状态，顺序是：没有 `spaceId` 或那个 Space 不存在 → `idle`；默认 Space 已归档 → `space-archived`；来源插件没装载 → `error`；其余用账号上报的健康状况。

### 4.2 托管订阅

事件流水、去重、回复、消息卡片现在都靠订阅编号工作，这一层**不改**。渠道在背后为每个要送到的 Space 维护一条订阅，叫「托管订阅」：

- 订阅记录加 `managedBy?: accountId`。有这个字段的订阅由订阅模块维护，Space 的订阅接口（`create`、`update`、`delete`）碰到它一律拒绝，错误写「这条订阅由渠道「{名}」管理，去 设置 › 渠道 里改」。
- 每个渠道在每个目标 Space 里**最多一条**托管订阅。目标 Space 是默认 Space 加上 `routes` 里出现的所有 Space。
- 托管订阅的 `name`、`replyAllowed` 和渠道一致，`enabled` 总是 `true`（关掉一个 Space 的接收，就把它从默认和指定里拿掉）。`filter` 是渠道的 `filter` 加上分流条件（第 5 节）。

### 4.3 什么时候同步

订阅模块按渠道记录重算这个渠道的全部托管订阅：该建的建，该改的改，多出来的删掉。下面几种情况都会触发：

- 保存渠道、删除渠道。
- 删除 Space（`forgetSpace`）：先从所有渠道里去掉这个 Space（是默认 Space 就清空 `spaceId`，在 `routes` 里就删掉那几项），再按上面的规则重算。
- 启动时把每个渠道都对一遍。

写入顺序是先写全局的渠道记录，再写各个 Space 的 `subscriptions.json`。中途失败也没关系，下次启动时会对齐。

归档 Space 不动渠道，那个 Space 的托管订阅按现有规则停掉。渠道行上显示「送到的 Space 已归档」（第 7.1 节），等用户取回 Space 或者改选别的 Space。

## 5. 分流

分流靠托管订阅的过滤条件把消息**分成互不重叠的几份**，事件进来后的流程不用改。现有的去重按 `(spaceId, event.id)` 做，照旧。

| 来源 | 分流依据 | 指定的 Space 那条托管订阅 | 默认 Space 那条托管订阅 |
| --- | --- | --- | --- |
| 飞书 | 群 ID（`chat_id`） | `chats` = 指定给它的群 | `excludeChats` = 所有被指定的群 |
| GitHub | 仓库 | `repositories` = 指定给它的仓库 | `repositories` = 仓库列表里没被指定的仓库 |
| 邮件 | 不分流 | — | 只有这一条 |

- 飞书私聊的 `chat_id` 不会出现在「按群指定」里，所以私聊总是进默认 Space。
- 飞书的过滤要新增 `excludeChats`：命中就不收。它只出现在托管订阅里，不在字段表里，用户看不到。
- GitHub 的仓库都被指定走了时，默认 Space 那条托管订阅不建（`repositories` 不能为空）。
- 指定的 Space 和默认 Space 是同一个时，等于没指定，保存时把这一项去掉。

## 6. 接口变化

### 6.1 来源的字段表（`@actspace/shared` 的 `space/subscription.ts`）

| 加什么 | 用处 |
| --- | --- |
| `SourceField.advanced?: boolean` | 为真时画在「高级设置」里 |
| `SourceDefinition.channel?: { nameFrom: string; route?: { label: string; field: string; targets: "source" \| "field" } }` | 只有渠道类来源有。`nameFrom`：自动名字取哪个账号字段。`route`：按什么分流。`label` 是界面上的「群」「仓库」；`field` 是托管订阅里放分流条件的过滤字段（`chats`、`repositories`）；`targets` 说可选项从哪来，`source` 表示问来源要（飞书），`field` 表示取表单里那个列表字段的值（GitHub） |
| `SourceDefinition.accountPresets?: { suffixes: string[]; values: Record<string, SpaceJsonValue> }[]` | 按邮箱后缀预填账号字段（C9）。由来源自己声明，界面不写死任何邮箱服务器 |
| `SourcePlugin.routeTargets?(account): Promise<{ key: string; label: string }[]>` | `targets: "source"` 的来源实现：飞书列出机器人所在的群 |

各来源的字段表：

| 来源 | 外面的（必填） | 高级设置 |
| --- | --- | --- |
| 飞书 | App ID、App Secret | 限定发送人 open_id。`chats` 从字段表里拿掉，改由分流管 |
| 邮件 | 邮箱地址、授权码、发信人白名单 | IMAP 服务器、端口、TLS；SMTP 服务器、端口、TLS |
| GitHub | GitHub 用户名、访问令牌、仓库 | 事件、只收 @ 我的、限定发送人 |

「消息送到」「按群指定 / 按仓库指定」「允许回复」「名字」是渠道页固定都有的部分，不写在字段表里。

邮件的预填表放在 `im-email` 里：qq.com 和 foxmail.com、163.com、126.com、yeah.net、gmail.com、icloud.com 和 me.com。Outlook 只支持 OAuth，第一版本来就用不了，不放进表里。

### 6.2 订阅服务（`SubscriptionService`）

| 变化 | 说明 |
| --- | --- |
| `listAccounts` → `listChannels(): ChannelView[]` | 渠道记录加状态：`connected`、`connecting`、`error`（带原因）、`idle`（还没选 Space）、`space-archived`（默认 Space 已归档）。状态取这个账号上报的健康状况 |
| `saveAccount` → `saveChannel(input)` | 输入是账号字段、密钥、`spaceId`（必填）、`routes`、`filter`、`replyAllowed`、`name?`。保存后同步托管订阅 |
| `deleteAccount` → `deleteChannel(id)` | 删掉渠道、密钥和它的全部托管订阅。不再因为「有订阅在用」而拒绝 |
| 新增 `routeTargets(kind, account): { key, label }[]` | 「按群指定」用。没保存过的渠道也能调，用表单里填的凭据；已保存的渠道，密钥留空时用存着的密钥 |
| `create`、`update`、`delete` | 拒绝渠道类来源和托管订阅。Space 里只能建定时和 Webhook |
| `list(spaceId)` | 照旧返回全部订阅，托管订阅带 `managedBy`，界面据此分到「接到这里的渠道」那一组 |
| `propose` | 渠道类来源直接拒绝，错误写给协调 Agent 看（第 8 节） |

桌面端的 IPC（`space-ipc.ts`、`guards.ts`、`desktop-bridge/contract.ts`）、渲染层的 `api/subscriptions.ts` 和 mock 跟着改名。

### 6.3 飞书

- `routeTargets`：分页调 `GET /open-apis/im/v1/chats`，返回机器人所在的群（群 ID 和群名）。这个接口需要应用开通「获取群组信息」权限（`im:chat:readonly`），没开通时返回清楚的错误：「没有读取群列表的权限。到飞书开放平台给应用加上「获取群组信息」权限，再点刷新。」
- 群名只显示名字，不显示人数（列表接口不返回人数，一个个去查太多了）。demo 里的人数不做。
- `test` 通过时，返回「连接正常，机器人「{应用名}」在 {N} 个群里」。应用名取自 `bot/v3/info`。顺带取一次群数量，取不到就只写「连接正常，机器人「{应用名}」」。
- 接收时多检查一项 `excludeChats`（第 5 节）。

## 7. 界面

### 7.1 设置 › 渠道

| 元素 | 显示什么 | 能做什么 | 状态 |
| --- | --- | --- | --- |
| 页头 | 标题「渠道」，说明「外面的人通过这些渠道找你。接入一次，再选消息送到哪个 Space。」 | — | 加载中、读取失败：按界面规范第 1 节 |
| 列表 | 一个圆角分组，每种渠道一行（飞书、邮件、GitHub，有几种渠道类来源就几行）。来源图标块；没接入时第一行写来源名，第二行一句话（飞书「机器人收到的私聊和群里 @ 它的消息」、邮件「白名单里的人发来的邮件」、GitHub「仓库里的 PR、评论和审阅」），右边「接入」 | 接入 | — |
| 已接入的行 | 第一行：名字加状态标签（已连接 / 连接中 / 出错 / 还没选 Space / Space 已归档）。第二行：「送到 {Space 名}」，有指定的再加「 · 另有 N 个群单独指定」（GitHub 写「个仓库」），没开回复的加「 · 不回复」。出错时第三行红字写原因。右边「编辑」 | 编辑 | 旧数据里同一种来源有几个账号时，各占一行，那一种不再显示「接入」行 |
| 底部说明 | 灰底小提示「定时和 Webhook 是某个 Space 自己的事，在那个 Space 的「设置 › 订阅」里建。」 | — | — |

### 7.2 接入页和编辑页

整页替换设置页的内容区，不用弹窗。标题左边是返回按钮，标题写「接入飞书」或「编辑飞书」，标题下一句说明加帮助链接（飞书写「在飞书开放平台建一个应用、打开机器人能力，把凭据填到这里。」，链接「怎么建应用」）。

从上到下：

1. **外面的字段**：字段表里 `advanced` 不为真的字段，必填的带红点。密钥字段的占位写「填进去之后只能覆盖，不能看」，编辑时写「已设置，留空不改」。
2. **消息送到**：Space 下拉，只列没归档的 Space。新建时默认选当前 Space，从 Space 的「去设置接入」进来时就是那个 Space，否则选最近用过的那个。提示：飞书「私聊和没单独指定的群，都进这个 Space。」，GitHub「没单独指定的仓库，都进这个 Space。」，邮件不写提示。
3. **高级设置**：折叠，默认收起。点「检查连接」成功后自动展开，邮件没认出后缀时也自动展开。展开后依次是：
   - **按群指定 / 按仓库指定**（只有带 `route` 的来源有）：每个群或仓库一行，右边下拉，第一项「跟默认走」，后面是各个 Space。飞书的群列表在「检查连接」成功后才去取，取到之前写「填好 App ID 和 App Secret、点「检查连接」后，这里列出机器人所在的群。」；编辑已有渠道时直接取。右上角有「刷新」。已经指定、但机器人已经不在里面的群，照样列出来，名字写群 ID，后面跟一句「机器人已不在这个群」，用户可以改回「跟默认走」。下面提示「某个群的消息送到别的 Space。一条消息只进一个 Space，不会两边都回。」
   - **允许回复**：开关，默认打开，提示「协调 Agent 可以在私聊和群里回复收到的消息。」（邮件写「回复邮件」，GitHub 写「在 PR 下回复」）。
   - 字段表里标了 `advanced` 的字段。邮件的服务器字段上方写「按 {后缀} 自动填好了，一般不用改。」或「没认出这个邮箱，填一下服务器。」改邮箱地址后缀时重新预填，但用户手动改过的字段不覆盖。
   - **名字**：占位就是自动名字，提示「在渠道列表和 Space 里显示。空着就用「{自动名字}」。」
4. **底栏**：结果行、红字校验、「检查连接」、编辑时多一个「断开」（危险色）、「取消」「保存」（有错时置灰）。

| 校验和结果 | 文案 |
| --- | --- |
| 没填必填字段 | 「先填 {字段名}」（白名单、仓库沿用现有文案「发信人白名单不能空，至少填一个」「填一个仓库，例如 shop/payments」） |
| 没选 Space | 「先选消息送到哪个 Space」（只在一个 Space 都没有时出现，这时下拉写「还没有 Space」） |
| 检查前就知道不行 | 「还没填 App ID 和 App Secret，没法检查」（其他来源同理） |
| 检查通过 / 失败 | 绿字用后端给的话；红字「连不上：{原因}」 |
| 保存成功 | 回到列表，toast「已接入飞书」或「已保存」 |
| 断开 | 确认框，标题「断开飞书」，正文「「{名}」的凭据会删掉，各个 Space 都不再收到它的消息。之前收到的消息还在。」按钮「断开」（红底）「取消」 |

### 7.3 Space 设置 › 订阅

| 元素 | 显示什么 | 能做什么 |
| --- | --- | --- |
| 页头 | 标题「订阅」，说明「外面的事件变成一条消息，交给这个 Space 的协调 Agent。」 | — |
| 分组「定时与 Webhook」 | 计数，右边「+ 新建」。列表和现在一样（图标块、名字加状态、第二行、开关、编辑），只是不含托管订阅 | 新建、编辑、开关。「新建」的选来源只剩定时和 Webhook 两张卡 |
| 分组「接到这里的渠道」 | 标题旁小字「在 设置 › 渠道 里管理」。每个托管订阅一行：图标块、渠道名加状态标签、第二行「默认送到这里」或「这些群送到这里：A、B」（GitHub 写仓库），右边「去设置」 | 「去设置」打开全局设置的渠道页，直接进这个渠道的编辑页 |
| 空 | 「还没有渠道送到这里。」，右边「去设置接入」 | 打开全局设置的渠道页 |

订阅表单里的「来源账号」字段和 `AccountField`、账号弹窗都去掉。

### 7.4 其他地方

- **消息流水的外部事件卡片**：点订阅名时，托管订阅打开全局设置里对应渠道的编辑页，其余照旧。
- **订阅提议卡片**：旧数据里待处理的渠道类提议，在迁移时删掉（第 9 节），卡片里不再出现。
- **设置导航**：「来源账号」改名为「渠道」，换成渠道图标，位置不变。

## 8. 协调 Agent

- `propose_subscription` 的说明改成：source 只能填 `schedule` 或 `webhook`。飞书、邮件、GitHub 是用户在「设置 › 渠道」里接入的，要用就请用户去那里接入，并选好送到这个 Space。
- 服务端拒绝渠道类提议，返回给 Agent 的错误：「飞书、邮件、GitHub 由用户在 设置 › 渠道 里接入，不能提议。请直接告诉用户去那里接入，并选好送到这个 Space。」
- 协调 Agent 系统提示里那句「觉得该订阅某个来源时，用 propose_subscription」相应改写。文字都登记在 `tool-space` 的 `texts.ts` 里。

## 9. 旧数据

V1 在 12-04 刚合进 main，现在的数据都是验收时留下的。升级时一次性处理：

- 来源账号原样保留，变成没选 Space 的渠道（状态「还没选 Space」）。
- 各个 Space 里渠道类来源的订阅（飞书、邮件、GitHub，且没有 `managedBy`）全部删掉，待处理的渠道类提议也删掉。
- 消息流水里引用这些订阅的旧卡片，按现有规则显示「已删除的订阅」。
- 迁移在订阅模块启动时做，做完在全局状态里记一个标记，只做一次。

## 10. 要改的地方

| 位置 | 改什么 |
| --- | --- |
| `packages/util/shared/src/space/subscription.ts` | 第 4、6.1、6.2 节的类型 |
| `packages/im/subscription` | 渠道记录、托管订阅的同步、`listChannels` / `saveChannel` / `deleteChannel` / `routeTargets`、Space 接口拒绝渠道类、`propose` 拒绝渠道类、`forgetSpace` 清理、迁移；`texts.ts` 加新文案 |
| `packages/im/im-feishu` | 字段表去掉 `chats`、标 `advanced`；`channel`；`routeTargets`；`excludeChats`；`test` 的返回文字 |
| `packages/im/im-email` | 字段表标 `advanced`；`channel`；`accountPresets` |
| `packages/im/im-github` | 字段表标 `advanced`；`channel`（按仓库） |
| `packages/space/tool-space` | `propose_subscription` 说明、协调 Agent 提示里那句 |
| `apps/desktop/src/main/space/space-ipc.ts`、`ipc/guards.ts`、`packages/util/shared/src/desktop-bridge/contract.ts` | 渠道接口 |
| `apps/desktop/src/renderer` | `settings/source-accounts/` 改成渠道页和接入页；设置导航；Space 订阅页分两组、选来源只剩两种、表单去掉账号字段；外部事件卡片的跳转；mock 和测试 |
| 文档 | V1-06 第 4、9、11.1 节；界面规范第 11、11.1、16 节；接口与界面清单；本专题 README；发布记录 |

## 11. 不做

- 一条消息同时送进几个 Space。
- 邮件按发件人分流。
- 渠道的总开关（想暂停就断开，或者改选别的 Space）。
- 飞书群人数、群头像。
- 托管订阅单独开关。
