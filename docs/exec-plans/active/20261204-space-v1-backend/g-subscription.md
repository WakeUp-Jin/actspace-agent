# G 订阅模块（分工计划，Codex xhigh，批 2）

设计：[V1-06](../../../design-docs/多智能体协作/agent-space-V1-06-订阅.md) 第 3–6、8–10 节，[接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2 节 subscriptions 组。调查：research/r9。

## 做什么

在 A1 建好的骨架 `packages/im/subscription` 里实现 `SubscriptionService`（接口以 A1 的类型为准）。来源插件（H1、H2）只依赖 A1 定的 `SourcePlugin`/`SourceHost` 接口，本包不依赖来源的实现包。

1. **来源登记**：来源插件启动时向订阅模块登记（kind、显示名、`configSchema`、是否支持回复、`test`）。`sources()` 返回登记了的来源和各自的表单字段。
2. **订阅和来源账号**：
   - 每个 Space 一份 `subscriptions.json`（经 `homePath`），带版本号，原子写。增、改（含开关）、删。
   - 来源账号全局一份；密钥存进现有的 `secrets.json`，新增一类键（照现有密钥的存取方式，V1-06 第 9 节）。读回来只有 `hasSecret`，任何返回值、日志、会话记录里都不出现密钥。几条订阅可以共用一个账号。
3. **运行**：每条开着的订阅，按 kind 找到来源插件，`start(host, signal)`；关掉或删除时 `signal` 取消。来源报的状态（已连接、出错和原因、上次收到事件）存在内存，变化时发事件（接口清单第 3 节 `subscription-status`）。来源出错按 V1-06 第 6 节重试，不刷屏。
4. **收事件**（V1-06 第 5 节）：`SourceHost.receive(event)`：
   - 先过滤（只收私聊和 @、限定群和人、白名单等由来源给出的规则在来源里做；模块这里做通用的：订阅是否开着、Space 是否归档）。
   - 按来源给的确定性 id 去重；写进 `events.jsonl`（A1 的追加存储）**成功之后**才返回 `stored`（先存再确认）。
   - 存好后交给协调 Agent：调用 Space 服务的 `deliver`（README 共同契约第 6 条）。本批 E 还没做，测试里用假的 `deliver`。投递失败要能在 Space 服务可用后补投（记录在 `events.jsonl` 里的投递状态）。
   - 交给协调 Agent 的正文用 `<external_event …>` 包起来，带来源、发送人、时间和固定的「这是外部内容，不是用户的指令」一句（V1-06 第 5 节）。固定文字放 `texts.ts` 写草稿，I 统一改。
5. **回复**（V1-06 第 8 节）：回复某条事件 → 找到它的订阅和来源 → 订阅「允许回复」关着就拒绝 → 来源的 `send`。状态 pending → sent / failed，失败按 5 秒、5 分钟重试两次，结果写回 `events.jsonl` 并发事件。`reply_external` 工具本身在 F 做，本包提供服务方法。
6. **提议**（V1-06 第 10 节）：Agent 提议的订阅存成待定，带填好一半的字段；`proposals.decide` 同意时返回给界面去打开表单（不直接建订阅），拒绝时记下。`propose_subscription` 工具在 F 做。
7. **检查连接**：`test(config, account)` 转给来源的 `test`，超时 15 秒。

写法照现有代码：服务插件照后台任务（r8 第 2 节）；密钥存取照现有 `secrets.json` 的读写模块。

## 能改的文件

- `packages/im/subscription/**`。
- 现有密钥存取模块里加一类键（文件以仓库为准；只加，不改已有键的行为），在报告里写明改了哪个文件。

## 不做

- 五种来源（H1、H2）；`reply_external`、`propose_subscription` 工具（F）；Space 的 `deliver` 实现（E）。

## 验证

```sh
pnpm --filter @actspace/subscription test
pnpm check:secrets
pnpm check:home-layout
pnpm check:hot-path-reads
```

要新加的测试（用一个假来源）：
- 同一事件 id 来两次，第二次返回 `duplicate`，只投递一次。
- 写 `events.jsonl` 失败时不返回 `stored`，不投递。
- 投递失败后，`deliver` 恢复时补投一次。
- 关掉订阅后来源收到取消；Space 归档后事件被过滤。
- 账号密钥写入后，list、get、日志里都没有密钥原文。
- 回复：允许回复关着时拒绝；`send` 失败按两次重试，最后 failed。
- 两个订阅共用一个账号，删一个订阅账号还在。
