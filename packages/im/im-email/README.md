# 邮件来源

向 `im.subscription` 登记 `email` 来源，使用 ImapFlow 收信、Nodemailer SMTP 回复。每个被启用订阅引用的账号只维护一个只读 INBOX 连接，配置变化先关旧连接；断开后 10 秒重连，取消/卸载关闭连接和计时器。

ImapFlow 和 Nodemailer（连同依赖约 2.4 MB 代码）在第一次连接邮箱时才加载：收信连接、测试连接、发回信。没有配置邮箱的 Host 不加载它们，`src/test/lazy-libraries.test.ts` 守着这一点。

## 配置

- 保存前在本地检查邮箱、服务器及端口、认证方式和发信人白名单。端口限 1 到 65535 的整数，白名单必须有至少一个完整邮箱地址。校验失败不建立连接。
- 账号：`email`，以及标为高级设置（`advanced`）的 `imapHost`、`imapPort`（默认 993）、`imapSecure`（默认 true）、`smtpHost`、`smtpPort`（默认 465）、`smtpSecure`（默认 true）。
- 渠道：登记时带 `channel: { nameFrom: "email" }`（没有分流，只送默认 Space）和 `accountPresets`，按邮箱后缀预填服务器：qq.com 和 foxmail.com、163.com、126.com、yeah.net、gmail.com、icloud.com 和 me.com（iCloud 发信是 587 加 STARTTLS）。Outlook 只支持 OAuth，不在表里。关闭直接 TLS 时强制 STARTTLS，不降级成明文登录。
- 密码/授权码仅经 `SourceRuntimeAccount.secret` 提供。仅支持密码或授权码，不支持 OAuth。
- 每条订阅的 `senders` 发信人白名单必填（完整邮箱地址列表，至少一个）。schema 标 required，`test` 和运行时再次验证，空白名单不接收事件。保存校验由订阅服务消费 schema 完成。
- 固定设置 `clientInfo: { name: "ActSpace", version: "1.0.0", vendor: "ActSpace" }`，由 ImapFlow 在支持 ID 的服务器登录后发送 IMAP ID，兼容 163/126 的要求。

## 收信与回复

ImapFlow 自动使用 IDLE，不支持时以 NOOP 替代；每分钟再做一次 NOOP 和 UID 查询兜底。只读取最近 24 小时邮件，不改已读标记。账号 + INBOX + UIDVALIDITY 作为游标命名空间，事件 ID 为 `email:<account>:<UIDVALIDITY>:<UID>`，每封 `receive` 成功返回（含 duplicate/filtered）后才持久化游标；失败会重连并重读。

逐条订阅匹配白名单、填充 `subscriptionIds`。自动回复、批量邮件、noreply、自己发出的邮件和超过 24 小时的邮件略过。正文优先纯文本，其次 HTML 简单转文字，不执行 HTML、不下载附件，正文最多读取 256 KiB；没有文本的邮件使用占位说明。回信发往原始 From 地址，不采用可能指向白名单外的 Reply-To。带原始 `inReplyTo`、`references` 和 `Auto-Submitted: auto-replied`。

同一 replyId 并发发送合并，成功记录持久化到来源状态，重启后正常重试不会再发送；Message-ID 按账号和 replyId 固定生成。**SMTP 已接受、发送状态未落盘时若崩溃，重试可能重复一封**；SMTP 没有通用的幂等提交机制，固定 Message-ID 不能承诺服务器必定去重。此窗口已由主会话确认。

## 验证

`pnpm --filter @actspace/im-email test` 使用 IMAP/SMTP 桩，覆盖白名单校验、渠道声明和后缀预填、IMAP ID 配置、过滤、多 Space 路由、先存后推进 UID、失败重读、取消、线程回复和重启去重。尚未使用真实邮箱验证 IMAP ID、服务器 IDLE/NOOP 与 SMTP 行为。
