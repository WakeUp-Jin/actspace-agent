# 本机 Webhook 来源

实现共享 `SourcePlugin`，装载登记 `webhook`，卸载注销。无账号、无回复能力。只有启用的订阅存在时才监听 `127.0.0.1`。第一次由系统随机挑选空闲端口，成功监听后写入来源的 `SourceHost.state`（键 `port`）；以后重启或重新启用都绑定已存端口。每条订阅分配并持久化随机路径，所以重启后完整地址不变。经 `im.webhook` 服务的 `endpoint(subscriptionId)` 获取当前完整地址。

订阅设置的独立端口入口是 `im.webhook.setPort(port?: number)`，不放进账号或订阅 filter。数字必须是 1–65535 的整数，保存后串行关闭旧监听并使用新端口；留空复用已存端口，只有从未存过才自动分配。端口由同一来源实例的全部订阅共享。占用时上报包含端口号和「在订阅设置里换一个端口」的错误，保留所选端口，不自动换号；`endpoint` 在监听失败时为空。更换端口会改变全部订阅地址，外部发送方需同步更新。来源未启动时不能调用设置方法。后续前端 IPC 可转调该方法。

filter 可填写 `template`，用 `{a.b}` 取 JSON 自有字段；留空发送整个 JSON。正文最多 32,000 字符。schema 的 `secret` 字段有 `generate: true`，由订阅模块生成/更换密钥，以 `SourceRuntimeSubscription.secret` 交给来源，不存进来源状态。更换配置后下一次请求立即用新密钥验证。

只收 POST application/json，读入过程中限制 1 MiB。只接受与实际端口一致的 127.0.0.1 / localhost Host 头。对原始 Buffer 算 HMAC-SHA256，校验 X-Hub-Signature-256 的格式和长度后用 timingSafeEqual 比较；验过才解析 JSON。每条订阅每分钟最多 30 个通过签名的请求。等待 receive 落盘后返回 202，不等待 Agent。存储失败返回 500，发送方可重试。

事件 id 为订阅 id 与原始正文 SHA256，字节相同的重试保持同一编号（相同正文的独立调用也会被订阅模块去重）。事件显式携带对应的 `subscriptionIds`。端口上没有管理接口。

验证：`pnpm --filter @actspace/im-webhook test`、`build`、`typecheck`。测试启动真实本机 HTTP 服务检查签名、Host、体积、限流、密钥轮换、实例隔离、重启地址稳定、端口占用报错及手动换端口；不访问公网。
