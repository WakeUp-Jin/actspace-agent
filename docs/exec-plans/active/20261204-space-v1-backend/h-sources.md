# H 五种来源（分工计划，Codex high，批 2，两个执行者）

设计：[V1-06](../../../design-docs/多智能体协作/agent-space-V1-06-订阅.md) 第 7 节（每种来源的字段和行为）。调查：research/r9（库、版本、限制，逐条照做）。

## 分工

| 执行者 | 来源 | 能改的目录 |
|---|---|---|
| H1 | 飞书、邮件 | `packages/im/im-feishu/**`、`packages/im/im-email/**` |
| H2 | 定时、GitHub、webhook | `packages/im/im-schedule/**`、`packages/im/im-github/**`、`packages/im/im-webhook/**` |

## 每个来源都要做

在 A1 建好的骨架里实现 `SourcePlugin`（接口以 A1 的类型为准），只依赖接口，不依赖订阅模块的实现：

- 启动时向订阅模块登记自己（kind、显示名、`configSchema` 即表单字段、是否支持回复）。
- `start(host, signal)`：连接或开始轮询；收到事件转成 `ExternalEvent`（确定性 id、发送人、正文、原始位置），调 `host.receive`；`signal` 取消时干净退出。状态经 `host.report` 报告（已连接、出错和原因）。
- `test(config, account)`：检查凭据和连通性，返回人话的结果。
- 支持回复的实现 `send`。
- 来源自己的过滤规则（只收私聊和 @、限定群和人、白名单、只收 @ 我的）在来源里做，返回 `filtered`。
- 给人看的报错写清原因和改法；给模型看的文字放 `texts.ts` 写草稿。

## 各来源要点（细节以 V1-06 第 7 节和 r9 为准）

1. **飞书**（H1）：`@larksuiteoapi/node-sdk` 的 WSClient 长连接 + `im.message.receive_v1`，不需要公网地址。handler 里只调 `host.receive`、立即返回，回复异步发（r9：高并发时长连接会静默丢事件）。回复用 `im.message.reply`。第一版不收图片和文件，收到时正文写「[图片，第一版不接收]」。
2. **邮件**（H1）：`imapflow` 收信，**固定设置 `clientInfo`**（163/126 要求 IMAP ID，否则 Unsafe Login）；IDLE，不支持时退化为定时 NOOP。**发信人白名单必填**，空的配置 `configSchema` 校验就不通过。回信用 `nodemailer`，带 `inReplyTo`、`references`。只支持密码或授权码登录，不支持 OAuth（报错写明）。
3. **定时**（H2）：`croner` 算下一次时间，支持每隔多久、每天几点、每周几几点、cron 表达式和时区。照 `harness-engineer` 的 `service.ts`、`state.ts`：存下次时间、30 秒检查一次、错过的只补一次。触发时的正文是用户填的那段话。不支持回复。
4. **GitHub**（H2）：直接用 `fetch` 调 REST，不引 Octokit。轮询新 PR、PR 评论、代码行评论；存 ETag 发 `If-None-Match`（304 不占主限额；分页时第 1 页 304 不代表后面没变）；「只收 @ 我的」按评论正文判断。回复发 PR 评论。fine-grained token 需要的权限写进 `test` 的报错。
5. **webhook**（H2）：内置 `http`，只监听 `127.0.0.1`，端口和路径自动生成；校验 `X-Hub-Signature-256`：对原始 Buffer 算 HMAC-SHA256，先比长度再 `timingSafeEqual`，验过再解析 JSON；读正文时就限 1 MiB；校验 Host 头。密钥可以重新生成。可选模板把 JSON 转成正文。不支持回复。

## 不做

- 订阅模块本身（G）。其他聊天软件（V1 不做）。

## 验证

```sh
pnpm --filter @actspace/im-feishu test     # H1
pnpm --filter @actspace/im-email test      # H1
pnpm --filter @actspace/im-schedule test   # H2
pnpm --filter @actspace/im-github test     # H2
pnpm --filter @actspace/im-webhook test    # H2
pnpm check:secrets
```

测试不连真实服务，用假的服务器或桩：
- 飞书：桩 WSClient 推一条私聊、一条群 @、一条普通群消息，后者被过滤；handler 不等待 `receive` 完成就返回。
- 邮件：本地 IMAP 桩或模拟 `imapflow`；白名单外的信被过滤；白名单空时配置校验失败；登录时发了 ID。
- 定时：假时钟下每种写法的下一次时间正确；错过三次只补一次；时区生效。
- GitHub：假的 HTTP 服务返回 200 后 304；带了 `If-None-Match`；同一条评论不重复。
- webhook：签名正确收下；签名错、超 1 MiB、Host 头不对都拒绝；只绑定 127.0.0.1。
