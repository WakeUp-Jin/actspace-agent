# 订阅五种来源：Node 库调研（r9）

说明：部分官方页面（github.com、docs.github.com）WebFetch 被拦，结论来自搜索摘要；标「未核实」的是我的经验判断，动手前要看类型定义/官方页确认。

## 1. 飞书
- 库：`@larksuiteoapi/node-sdk`（当前约 1.73.x），MIT。
- 长连接：支持。`new Lark.WSClient({appId, appSecret})`，`wsClient.start({eventDispatcher})`，`new Lark.EventDispatcher({}).register({'im.message.receive_v1': handler})`。不需要公网地址。
- 开放平台配置：企业自建应用 → 开启机器人能力 → 事件与回调 → 订阅方式选「使用长连接接收事件」→ 添加事件 `im.message.receive_v1`。控制台保存这个模式时，客户端必须正在连着（先启动再保存）。权限要勾「接收消息」类（私聊、群里 @ 机器人）和「发送消息」类；具体权限点名称未逐个核实。
- 发送：`client.im.message.create`（receive_id_type=chat_id）。回复到原消息：`client.im.message.reply({path:{message_id}, data:{content, msg_type, uuid}})`，对应 `POST /im/v1/messages/:message_id/reply`（未核实类型定义；`uuid` 去重字段同类接口都有，需确认）。
- 体积与依赖：解包约 29 MB（版本越来越大，1.11 时才 5 MB），依赖 axios、ws、protobufjs、qs 等 7 个。
- 限制：issue #201（1.70/1.71）报告高并发时长连接会静默丢事件。处理函数必须立刻返回，回复异步做；配合「先存后确认」，handler 里只做存+返回。
- 结论：用官方 SDK；打包体积大要接受，或只引 WSClient 相关；handler 里不做慢活。

## 2. 邮件
- 收信：`imapflow`（postalsys，约 2.12.x），MIT。支持 IDLE：选中邮箱后空闲 15 秒自动进 IDLE，服务器不支持则退化为 NOOP 轮询；新信通过 `exists` 事件（`{path,count,prevCount}`）通知。
- 163/126/188：确认要发 IMAP ID（RFC 2971），否则 LOGIN 成功但 SELECT 报 `Unsafe Login`。imapflow 构造参数里设 `clientInfo: {name, version, vendor}` 就会在 LOGIN 后自动发 ID（n8n PR #40294、deskmail PR #11 在 126 上实测通过）；服务器没声明 ID 能力时不发，对其他邮箱无副作用。有的资料说要在登录前发，imapflow 的做法（登录后）在实测里可用。所以：**必须固定设置 clientInfo**。
- QQ 邮箱：默认关闭 IMAP/SMTP，要在网页「设置→账号与安全→安全设置」开启并（短信验证后）生成 16 位授权码；imap.qq.com:993 SSL，smtp.qq.com:465 SSL；改 QQ 密码后旧授权码可能失效。foxmail 同理。
- Gmail：需开两步验证后生成应用专用密码，imap.gmail.com:993、smtp.gmail.com:465/587（只查到第三方指南，未读到 Google 官方原文；另 Workspace 账号可能被管理员禁用应用密码，未核实）。
- 回信：`nodemailer`（约 7.x/8.x，许可证 MIT-0，未核实），消息选项用 `inReplyTo`（原信 Message-ID）和 `references`，可让对方客户端归入同一往来（来自经验，搜索未覆盖）。
- 结论：imapflow + nodemailer；163 系必须配 clientInfo；IDLE 可用，仍要有「断线重连+每分钟兜底查询」。

## 3. GitHub
- 条件请求：官方文档写明，带 Authorization 的请求返回 304 时不占主限额；需要先存 `etag`，下次发 `If-None-Match`。有人 2026-11 实测连续 10 个 304 后 used 不增。注意：分页时第 1 页 304 不代表后面页没变；GraphQL 不支持条件请求。
- 接口：PR 列表 `GET /repos/{o}/{r}/pulls`（可 `sort=updated&direction=desc`）；PR 下普通评论走 issues 评论 `GET /repos/{o}/{r}/issues/comments?since=` 或 `/issues/{n}/comments`；代码行评论 `GET /repos/{o}/{r}/pulls/comments?since=`（整仓库一次取，比逐 PR 取省请求）。轮询间隔遵守响应头 `X-Poll-Interval`。
- 回复：`POST /repos/{o}/{r}/issues/{n}/comments`（普通评论）；代码行回复 `POST /repos/{o}/{r}/pulls/{n}/comments/{id}/replies`。
- fine-grained token 权限：读 PR 用 Pull requests: Read（读 PR 本体也可用 Contents: Read）；读评论用 Pull requests: Read 或 Issues: Read；回复需 Pull requests: Write（或 Issues: Write）。一个 token 只能属于单个用户或组织名下的仓库；别人的仓库要对方授权，或用 classic token。
- 库：直接 `fetch`。我们只用 3–4 个接口，要自己管 ETag，@octokit/rest 的节流/重试插件帮助不大，还会增加依赖。
- 结论：直接 fetch + 自己存 ETag/since，不引 Octokit。

## 4. 定时
- 仓库里没有 cron 库：package.json 中未发现 croner/cron-parser/node-cron。已有范例是 `packages/harness-evolution/harness-engineer/src/service.ts`、`state.ts`（存下次时间，30 秒检查，错过补一次），可直接复用「存下次时间+轮询」的做法，只缺「五段 cron 算下一次」。
- `croner`（当前 11.x），MIT，零依赖，Node >=18，`new Cron(expr,{timezone}).nextRun(from)` / `nextRuns()`，支持时区、秒、L/W/# 等；还能自己调度，但我们只用它算下一次时间。
- `cron-parser`（5.x），MIT，只解析，依赖 Luxon，有 `tz` 选项和 DST 处理。
- 结论：用 croner（零依赖，时区好用）；「每隔多久/每天几点」自己算，只有五段 cron 才调 croner。

## 5. webhook
- 用 Node 内置 `http`，监听 127.0.0.1，不需要库。
- HMAC 校验要点：
  1. 用**原始字节**（Buffer）算，不要先 JSON.parse 再 stringify；先累加读完 body，超过 1 MiB 立即断开。
  2. `expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex')`。
  3. 比较前先看两边长度相同（`timingSafeEqual` 长度不同会抛异常），再用 `crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))`。
  4. 缺头、格式不对一律 401，不区分原因。
  5. 签名通过后才 JSON.parse；校验 Host 头只接受 127.0.0.1/localhost 带端口，挡 DNS rebinding；可选加时间戳头防重放（GitHub 风格本身没有）。
- 结论：内置 http + crypto，几十行。

## 来源
- 飞书长连接文档：https://open.larksuite.com/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-/use-websocket
- 飞书 Node SDK：https://github.com/larksuite/node-sdk ；issue #201：https://github.com/larksuite/node-sdk/issues/201 ；npm：https://www.npmjs.com/package/@larksuiteoapi/node-sdk ；体积/依赖：https://intel.aikido.dev/packages/npm/@larksuiteoapi/node-sdk
- 163 Unsafe Login / clientInfo：https://github.com/n8n-io/n8n/pull/40294 ，https://github.com/kuangxingye-design/deskmail/pull/11 ，https://github.com/HKUDS/nanobot/issues/1123
- imapflow：https://github.com/postalsys/imapflow ，https://github.com/postalsys/imapflow/issues/210
- QQ 邮箱授权码：https://www.laifa.xin/en/youxiang/106-tengxun-qqyouxiang-tencent-personal-email ；Gmail 指南：https://www.jisusell.com/wiki/email-imap-setup-guide.html
- GitHub 条件请求：https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
- fine-grained 权限：https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens ，https://docs.github.com/en/rest/pulls/comments ，https://docs.github.com/en/rest/issues/comments
- croner：https://www.npmjs.com/package/croner ；cron-parser：https://www.npmjs.com/package/cron-parser
