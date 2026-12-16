# GitHub 来源

实现共享 `SourcePlugin`，装载登记 `github`，卸载注销；使用内置 fetch 调 GitHub REST API，无 Octokit。

检查连接和保存前都校验仓库格式、事件类型和轮询间隔。新填的间隔不能小于 60 秒。以前保存的更短间隔仍按至少 60 秒运行，修改配置时会提示纠正。

账号的 `config.login` 是令牌所属用户名，`secret` 是访问令牌。登记时带 `channel: { nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } }`，渠道可以按仓库指定到别的 Space，托管订阅的 `repositories` 就是分到那个 Space 的仓库；除 `repositories` 外的 filter 字段都标了 `advanced`（高级设置）。filter：`repositories` 是 owner/repo 数组；`events` 是 `pulls`（新 PR）、`comments`（PR 普通评论）、`reviews`（代码行评论）的数组；可选 `mentionsOnly`、`senders` 用户名数组及 `pollSeconds`（最低 60）。同一账号、仓库只轮询一次，按每条订阅过滤，事件携带所有命中的 `subscriptionIds`。自己及 Bot 账号产生的内容略过；普通 issue 评论不进入事件。

每页独立保存 ETag、分页链接和当前页事件编号；第一页 304 仍检查已知后页。接收成功后才保存页状态和时间游标，评论用 since 续读，编辑算新事件。PR 使用创建时间判新，避免更新 PR 时重复触发。请求串行，遵守 x-poll-interval、retry-after 和限额重置时间；退出时取消正在进行的请求。

回复统一发 PR 普通评论。使用 replyId 的 SHA256 隐藏标记，分页查重后再发送，同实例发送串行。远端目标不存在返回 gone；网络结果不明时由订阅模块重试并再次查标记。没有远端原子幂等键，跨独立进程同时发送同一个 replyId 不在此保证范围内。

fine-grained token 必须授权目标仓库并有 Pull requests: Read；回复需 Pull requests: Write 或 Issues: Write。test 检查账号与仓库读取，写权限只提示要求，不发送试验评论。

验证：`pnpm --filter @actspace/im-github test`、`build`、`typecheck`。测试注入 fetch 响应桩，不连接真实 GitHub。
