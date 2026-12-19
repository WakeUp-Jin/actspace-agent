# 飞书来源

向 `im.subscription` 登记 `feishu` 来源。每个被启用订阅引用的账号共用一条官方 SDK WebSocket 长连接，配置变化时先关闭旧连接；卸载或取消时关闭连接与计时器。

SDK（连同依赖约 7 MB 代码）在第一次要连飞书时才加载：建立长连接、测试连接、读群列表、发回复。没有配置飞书渠道的 Host 不加载它，`src/test/lazy-sdk.test.ts` 守着这一点。

## 配置

- 账号 `appId`，密钥经 `SourceRuntimeAccount.secret` 提供，不写入非密钥配置。飞书企业自建应用需启用机器人能力、长连接接收事件、`im.message.receive_v1` 接收消息及回复权限。
- 渠道：登记时带 `channel: { nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } }`，自动名字取 App ID 前 8 位。字段表里只有 `senders`（发送人 open_id 列表，高级设置，空列表表示不额外限制）；`chats` 不在字段表里，由渠道的「按群指定」生成到托管订阅里。托管订阅的过滤还可能带 `chats`（只收这些群）和 `excludeChats`（命中这些群就不收，默认 Space 那条用它避开被指走的群）。
- `routeTargets`：分页调 `GET /open-apis/im/v1/chats`，返回机器人所在的群（群 ID 和群名）；没开「获取群组信息」权限（`im:chat:readonly`）时返回带中文操作提示的错误。`test` 通过时返回「连接正常，机器人「{应用名}」在 {N} 个群里」，取不到群数量就省掉后半句。
- 只接收人的私聊及明确 @ 当前机器人的群消息；@ 其他人、普通群消息和机器人自己的消息不进入订阅。按每条订阅分别计算 `subscriptionIds`。
- 发送者：`sender.id` 是 open_id（过滤 `senders` 和去重用）；`sender.name` 直接写渠道名（账号名），不调通讯录接口查真名（要额外权限，私聊为主时也用不上）。界面和给协调 Agent 的消息都只显示这个名字。
- 消息 ID 直接作为确定性事件 ID。图片正文为 `[图片，第一版不接收]`，文件和其他消息也只发送占位文字，不下载。

## 确认与回复

handler 只执行过滤和 `host.receive`，最多等待 2 秒。通常本地追加存储完成后才返回；超过 2 秒先返回，存储在后台继续并 report 提示。**超时返回后、后台落盘前若应用崩溃，可能丢失该事件**。此折中由主会话明确确认。handler 内不投递协调 Agent、不回复；回复由订阅模块另行调用 `send`，走 `im.message.reply`，使用 replyId 的 SHA-256 前 32 位作为平台去重 UUID。

SDK 自行负责 WebSocket 重连并上报连接状态；初始化失败 10 秒后重试。错误不直接转发 SDK 原始响应，避免泄露凭据。

## 验证

`pnpm --filter @actspace/im-feishu test` 使用连接桩和假时钟，覆盖过滤、`excludeChats`、`routeTargets`、渠道分流（一条消息只进一个 Space）和多 Space 路由、正常持久化等待、2 秒超时、持久化失败、取消/配置变更、回复 UUID 和双实例登记。没有使用真实飞书凭据验证平台连通性。
