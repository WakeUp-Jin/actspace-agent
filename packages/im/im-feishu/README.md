# 飞书来源

向 `im.subscription` 登记 `feishu` 来源。每个被启用订阅引用的账号共用一条官方 SDK WebSocket 长连接，配置变化时先关闭旧连接；卸载或取消时关闭连接与计时器。

## 配置

- 账号 `appId`，密钥经 `SourceRuntimeAccount.secret` 提供，不写入非密钥配置。飞书企业自建应用需启用机器人能力、长连接接收事件、`im.message.receive_v1` 接收消息及回复权限。
- 订阅过滤 `chats`（群 ID 列表）、`senders`（发送人 open_id 列表），空列表表示不额外限制。
- 只接收人的私聊及明确 @ 当前机器人的群消息；@ 其他人、普通群消息和机器人自己的消息不进入订阅。按每条订阅分别计算 `subscriptionIds`。
- 消息 ID 直接作为确定性事件 ID。图片正文为 `[图片，第一版不接收]`，文件和其他消息也只发送占位文字，不下载。

## 确认与回复

handler 只执行过滤和 `host.receive`，最多等待 2 秒。通常本地追加存储完成后才返回；超过 2 秒先返回，存储在后台继续并 report 提示。**超时返回后、后台落盘前若应用崩溃，可能丢失该事件**。此折中由主会话明确确认。handler 内不投递协调 Agent、不回复；回复由订阅模块另行调用 `send`，走 `im.message.reply`，使用 replyId 的 SHA-256 前 32 位作为平台去重 UUID。

SDK 自行负责 WebSocket 重连并上报连接状态；初始化失败 10 秒后重试。错误不直接转发 SDK 原始响应，避免泄露凭据。

## 验证

`pnpm --filter @actspace/im-feishu test` 使用连接桩和假时钟，覆盖过滤和多 Space 路由、正常持久化等待、2 秒超时、持久化失败、取消/配置变更、回复 UUID 和双实例登记。没有使用真实飞书凭据验证平台连通性。
