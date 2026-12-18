# 定时来源

实现共享 `SourcePlugin`，装载时登记 `schedule`，卸载时注销。无账号、无回复能力。

订阅 filter：`mode` 为 `interval` / `daily` / `weekly` / `cron`；分别使用 `minutes`（至少 1）、`time`（HH:mm）、`weekday`（0–6，0 是周日）和五段 `cron`。`timezone` 使用 IANA 时区，`text` 是触发正文。每天/每周/cron 都由 Croner 按时区计算。

通过 `SourceHost.state` 保存每条订阅的配置指纹、下次触发时间与待持久化事件时间。每 30 秒串行检查，重启错过多次只补最近一次；接收失败保留同一事件编号以供重试。配置变化会重算下次时间。事件明确携带该订阅的 `subscriptionIds`。

检查连接时以订阅的时区显示下一次日期和时间，附带时区名。事件的 `at` 仍用 UTC，重试和补发沿用首次选择的到期时间。

验证：`pnpm --filter @actspace/im-schedule test`、`build`、`typecheck`。测试使用假时钟，不连接外部服务。
