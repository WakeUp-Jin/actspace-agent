# Subscription

Host 全局服务 `im.subscription`。公共方法使用 `@actspace/shared` 的 `SubscriptionService`；来源只经 `registerSource` 登记，不依赖具体来源实现。

## Host 接线

插件 inject `space.service` 和 `actspace.host.subscription`。后者使用本包导出的 `SUBSCRIPTION_HOST_PORT` 提供（桌面端由 `SettingsService.subscriptionSecrets()` 经设置存储给出；没有密钥库的 Host 不提供它，Host 启动时整组订阅插件和来源插件不装，记一条诊断，见 `startup/boot.ts`）：

```ts
interface SubscriptionHostPort {
  readonly dataRoot: string;
  readonly secrets: {
    get(id: string): Promise<string | undefined>;
    set(id: string, value: string): Promise<void>;
    delete(id: string): Promise<void>;
  };
}
```

Host 必须通过已有设置存储串行读写 secrets.json，不能在另一份文件快照里单独改凭据。键用 `subscription:account:<id>` 和 `subscription:subscription:<id>`，存放于现有 `providerCredentials` 字典。桌面端白名单只对 v2 接受新键，不改变旧版迁移和连接 Key 行为。读回账号和订阅只有 `hasSecret`；来源的运行配置可以读取实际凭据。生成型 secret 字段在保存空值时生成 32 字节十六进制值，省略时保留已有值。生成的明文只在生成它的那一次 `create` / `update` / `saveAccount` / `decideProposal(approve)` 的返回里带一次（`generatedSecret`），不进记录、事件和日志，之后读回仍只有 `hasSecret`。

独立构造用 `createSubscriptionService({ dataRoot, secrets, space })`，启动时 `await service.open()`，停止时 `await service.dispose()`。单个 dataRoot 只能有一个写实例；`AppendOnlyJsonl` 的租约由全局 Host 的单实例所有权保证。插件的 effect 负责释放连接、定时器和日志。

## 存储与运行

- `spaces/<id>/subscriptions.json`：schemaVersion 1，订阅、提议和归档状态，临时文件、fsync、rename 原子写。
- `spaces/<id>/events.jsonl`：通用追加存储，顺序号、校验和、fsync 和尾行恢复。首条 stored 保留事件正文供失败/重启补投；后续状态只追加元数据。按 Space + 事件 id 索引，热路径不重读历史。
- `plugins/subscription/state.json`：全局来源账号（无密钥）及按来源 kind 隔离的游标。

每个 kind 一个来源运行实例。配置快照包含该来源所有活动订阅及去重的账号，配置变化通知来源；没有活动订阅时取消 signal。替换运行实例先等旧实例清理。账号或订阅级 error 只更新对应状态，具体来源处理局部重连；整个 start 失败或来源整体 error 则按 5 秒、之后每 5 分钟重试。

来源先匹配自己的过滤条件，在 ExternalEvent.subscriptionIds 中列明命中目标。模块再检查账号、kind、启用和归档；同一 Space 命中几条订阅只投递一次，按创建顺序选主订阅，事件行 subscriptionIds 保留全部命中 id。不同 Space 各自存储和投递。

receive 在 durable stored 后确认，不等待协调 Agent；投递失败后台补投。Space 的 deliver 必须对 `(spaceId, event.id)` 幂等，以覆盖“邮箱已写入、delivered 尚未记录”时退出的窗口。external event 原样交给 Space，正文封装草稿 `formatExternalEvent` 供 Space 使用。

回复按主订阅的权限和来源发送，先记 pending，再发送；失败在 5 秒、5 分钟后重试，使用相同 replyId。结果追加到日志，并发 `SubscriptionChange.type = "reply"`；最终失败给协调 Agent 一条通知。等待中的回复和重试时间可在重启后恢复。没有来源插件或 Space 已归档时等待，不消耗发送次数。归档不会撤回已经在网络上的发送。

界面的「重试」走 `retryReply({ spaceId, eventId })`：只有最后一条回复是最终失败状态才重发，沿用原来的 replyId（来源按它去重）并重新开始一轮 5 秒、5 分钟的重试；已经发出（`sent`）、还在发送（`pending`）、从没回复过的拒绝，错误码 `CONFLICT`，原因写在 `message` 里。订阅读回（`list`、`create`、`update`）的视图带只读的 `endpoint`：来源插件（webhook）实现可选的 `endpoint(subscriptionId)` 时，给出这条订阅现在的本机地址 `http://127.0.0.1:<端口>/webhook/<48 位十六进制>`；还没分配端口、订阅停用或来源不监听时没有这个字段。地址里没有签名密钥。

提议只存待定；`decideProposal(approve)` 要求用户已补全的 SubscriptionInput，在一次原子写中创建订阅并批准提议，拒绝不创建订阅。界面打开预填表单不应提前调用 approve。

## 验证

`pnpm --filter @actspace/subscription test`、`typecheck`、`build`。假来源覆盖持久化、幂等、跨 Space 分发、权限、取消、凭据隔离、失败重试、恢复和双实例隔离。`events.volume.test.ts` 比较 1k/10k 历史事件下的读取次数，不依赖计时；它不是会话日志读取计数的 `*.scale.test.ts`，不登记。
