# Subscription

Host 全局服务 `im.subscription`。公共方法使用 `@actspace/shared` 的 `SubscriptionService`；来源只经 `registerSource` 登记，不依赖具体来源实现。

## Host 接线

插件 inject `space.service` 和 `actspace.host.subscription`。后者使用本包导出的 `SUBSCRIPTION_HOST_PORT` 提供（由服务的设置插件给出；没有密钥库的 Host 不提供它，Host 启动时整组订阅插件和来源插件不装，记一条诊断，见 `startup/boot.ts`）：

```ts
interface SubscriptionHostPort {
  readonly dataRoot: string;
  readonly secrets: {
    transact<T>(write: () => Promise<T>): Promise<T>;
    readConfig(key: string): Promise<unknown>;
    writeConfig(key: string, value: unknown): Promise<void>;
    afterCommit(fn: () => void): void;
    onAbort(fn: () => void): void;
    get(id: string): Promise<string | undefined>;
    set(id: string, value: string): Promise<void>;
    delete(id: string): Promise<void>;
  };
}
```

服务设置插件提供 `port("subscription")`，在 `service-settings.json` 中同时发布配置和凭据引用，密钥由设置插件单独管理。订阅使用 `subscription:account:<id>` 和 `subscription:subscription:<id>`。读回账号和订阅只有 `hasSecret`；来源的运行配置可以读取实际凭据。生成型 secret 字段在保存空值时生成 32 字节十六进制值，省略时保留已有值。生成的明文只在生成它的那一次 `create` / `update` / `saveChannel` / `decideProposal(approve)` 的返回里带一次（`generatedSecret`），不进记录、事件和日志，之后读回仍只有 `hasSecret`。

独立构造用 `createSubscriptionService({ dataRoot, secrets, space })`，启动时 `await service.open()`，停止时 `await service.dispose()`。单个 dataRoot 只能有一个写实例；`AppendOnlyJsonl` 的租约由全局 Host 的单实例所有权保证。插件的 effect 负责释放连接、定时器和日志。

## 存储与运行

- 保存渠道时，来源可用同步的 `validateChannel({ config, filter })` 校验非密钥字段。收到错误提示则保留原配置、凭据和订阅，不做网络检查。检查连接仍由用户主动发起。
- 设置端口按 Space 编号保存订阅、提议和归档状态。发布成功后，来源刷新和过期游标清理分别执行。失败时由插件记录不含凭据的诊断，下次刷新或启动再试，已提交的写入仍返回成功。
- 新建、修改、删除订阅或改变渠道分流时，只向订阅列表发生变化的 Space 发送 `list-changed`。通知在配置提交后发出，不含配置值。客户端据此重读列表，普通收件只推送 `status`。
- 只向运行配置确实变动的来源发送 `onConfigurationChange`，凭据轮换也算变动。注册或调整其他来源不重置本来源的轮询和长连接。
- `spaces/<id>/events.jsonl` 使用通用追加存储，支持顺序号、校验和、fsync 和尾行恢复。首条 stored 保留事件正文供失败或重启后补投，后续状态只追加元数据。启动回放时按写入顺序从 stored 行恢复每条现有订阅最近一次收件的事件时间，包含同一事件命中的多条订阅和已停用订阅。送达或回复回执不更新收件时间。按 Space + 事件 id 索引，热路径不重读历史。
- 同一次启动回放和写入成功的回调还按渠道账号、事件 id 记录收件份数。只有一个目标的托管订阅额外检查这个索引，分流变化后重投也不会把旧消息带到别的 Space。显式多目标仍逐个 Space 去重，允许出错时补投未写入的目标。删除 Space 时只减去其日志持有的份数，最后一份移除后才释放索引项。索引不保存正文。
- 设置端口的 `global` 保存全局渠道、路由、过滤、回复权限。来源游标按种类隔离，写入 `plugins/subscription/cursors.json`，不改变配置版本。形如 `名称:sub_<UUID>` 的游标跟随订阅，在删除发布后清理，忽略迟到的轮询写入。归档保留游标，账号进度、来源端口和回复回执另存，不随订阅删除。
- 删除 Space 时一次提交渠道路由、订阅、提议和密钥引用的变动。先释放设置与订阅队列，让在途投递写完回执，再关闭并删除事件文件。发布前失败保留原配置。发布后若事件文件清理失败，仍可重试删除或恢复 Space，已删除的订阅和提议不随之恢复。

每个 kind 一个来源运行实例。配置快照包含该来源所有活动订阅及去重的账号，配置变化通知来源；没有活动订阅时取消 signal。替换运行实例先等旧实例清理。账号或订阅级 error 只更新对应状态，具体来源处理局部重连；整个 start 失败或来源整体 error 则按 5 秒、之后每 5 分钟重试。

来源先匹配自己的过滤条件，在 ExternalEvent.subscriptionIds 中列明命中目标。模块再检查账号、kind、启用和归档；同一 Space 命中几条订阅只投递一次，按创建顺序选主订阅，事件行 subscriptionIds 保留全部命中 id。不同 Space 各自存储和投递。

receive 在 durable stored 后确认，不等待协调 Agent；投递失败后台补投。Space 的 deliver 必须对 `(spaceId, event.id)` 幂等，以覆盖“邮箱已写入、delivered 尚未记录”时退出的窗口。external event 原样交给 Space，正文封装草稿 `formatExternalEvent` 供 Space 使用。

回复按主订阅的权限和来源发送，先记 pending，再发送；失败在 5 秒、5 分钟后重试，使用相同 replyId。结果追加到日志，并发 `SubscriptionChange.type = "reply"`；最终失败给协调 Agent 一条通知。等待中的回复和重试时间可在重启后恢复。没有来源插件或 Space 已归档时等待，不消耗发送次数。归档不会撤回已经在网络上的发送。

界面的「重试」走 `retryReply({ spaceId, eventId })`：只有最后一条回复是最终失败状态才重发，沿用原来的 replyId（来源按它去重）并重新开始一轮 5 秒、5 分钟的重试；已经发出（`sent`）、还在发送（`pending`）、从没回复过的拒绝，错误码 `CONFLICT`，原因写在 `message` 里。订阅读回（`list`、`create`、`update`）的视图带只读的 `endpoint`：来源插件（webhook）实现可选的 `endpoint(subscriptionId)` 时，给出这条订阅现在的本机地址 `http://127.0.0.1:<端口>/webhook/<48 位十六进制>`；还没分配端口、订阅停用或来源不监听时没有这个字段。地址里没有签名密钥。

## 渠道与托管订阅（V1-07）

来源账号就是渠道，`configSchema.account` 不空的来源是渠道类，其余（定时、Webhook）是触发器。`listChannels`、`saveChannel`、`deleteChannel`、`routeTargets` 取代了原来的账号三件套：

- `saveChannel` 的输入是整张表单：`spaceId` 必填，没给的 `routes`、`filter` 按空算，`replyAllowed` 默认打开；只有密钥「不给 = 保持原样」，带 `id` 且没给密钥时 `routeTargets` 和检查连接也用存着的密钥。`name` 空着就按来源声明的 `channel.nameFrom` 自动取「{来源名} · {标识}」并存下来（字段名以 `id` 结尾的取前 8 位，如飞书 App ID）。指定的 Space 等于默认 Space 的 `routes` 项保存时去掉。
- 渠道在每个目标 Space（默认 Space 加 `routes` 里的 Space）里最多有一条托管订阅（`managedBy` = 渠道 id），`enabled` 恒为真，`name`、`replyAllowed` 跟渠道一致，过滤条件是渠道的 `filter` 加分流条件：`targets: "source"`（飞书）指定的 Space 得 `chats`、默认 Space 得 `excludeChats`（通用键名 `"exclude" + 首字母大写的字段名`）；`targets: "field"`（GitHub）指定的 Space 得 `repositories`，默认 Space 得没被指走的仓库，指光了就不建默认那条。没有默认 Space（`idle`）时一条托管订阅都没有。
- 保存、删除、`forgetSpace`、启动和来源登记时对齐托管订阅。Host 配置写先进入订阅队列，再进入设置队列核对版本。一次提交包含账号、各 Space 的托管订阅及凭据引用。失败恢复内存状态，成功后通知和刷新来源。事件分发使用内存索引。
- `forgetSpace`：先从所有渠道里去掉这个 Space（默认 Space 清空 `spaceId`，`routes` 里的项删掉），再重算。归档 Space 不动渠道，托管订阅按原有规则停掉。
- 状态汇总 `ChannelView.status`：没有 `spaceId` 或那个 Space 不存在是 `idle`；默认 Space 已归档是 `space-archived`；来源插件没装载是 `error`；其余取该账号上报的健康状态（没有就取来源整体的），`connecting` 和 `stopped` 归为 `connecting`，`error` 带去掉凭据的原因。
- Space 的 `create` / `update` / `delete` 拒绝渠道类来源和托管订阅，`propose` 拒绝渠道类来源，原因都是中文，文字在 `texts.ts`。
- 启动只读当前设置格式。旧订阅、提议和密钥留在原处，不执行迁移或清理。

提议只存待定；`decideProposal(approve)` 要求用户已补全的 SubscriptionInput，在一次原子写中创建订阅并批准提议，拒绝不创建订阅。界面打开预填表单不应提前调用 approve。

## 验证

`pnpm --filter @actspace/subscription test`、`typecheck`、`build`。假来源覆盖持久化、幂等、跨 Space 分发、权限、取消、凭据隔离、失败重试、恢复和双实例隔离。`events.volume.test.ts` 比较 1k/10k 历史事件下的读取次数，不依赖计时；它不是会话日志读取计数的 `*.scale.test.ts`，不登记。

## 协议

全局插件在 `host-methods.ts` 登记订阅、渠道、提案和回复方法，随服务释放。变更经 Host 主题送往客户端。
