# J 文档同步和验收（步骤计划，Sonnet，批 6）

## 第一部分：文档同步

1. `docs/design-docs/多智能体协作/README.md`、V1-01 的状态行：改成「后端已实现（本计划），界面未做」。V1-02 到 V1-06 每份的「要改的地方」「核实结果」按实际代码更新文件路径（以 `git diff main --stat` 为准）。
2. 新包的 README（`packages/space/README.md`、`packages/im/README.md` 和每个包的 README）写清：是什么、提供什么服务、存在哪、谁调用它。
3. `docs/design-docs/index.md` 不新增条目（已有）；`pnpm check:docs` 通过。

## 第二部分：全量检查

按顺序跑，输出写到 `tmp/space-j-<命令>.log`，只看结尾：

```sh
pnpm typecheck
pnpm test
pnpm test:scripts
pnpm lint
pnpm check:docs
pnpm check:packages
pnpm check:plugin-catalog
pnpm check:desktop-build-graph
pnpm check:secrets
pnpm check:package-cutover
./scripts/ci.sh
```

期望：全部通过。有失败的，记下命令、失败的测试名、报错前 20 行，按文件归属报告主会话，不自己修。

## 第三部分：照清单验收

每项写一个测试或一段脚本（放各包 `src/test/` 下，名字带 `acceptance`），跑通算过。用假的模型（仓库里已有的测试模型桩），不连真实服务。

1. 只有底座时，发给模型的请求和 main 分支逐字节相同。
2. 建一个全局 Agent，在它下面新建会话，跑一轮用的是它的 harness 和它的模型。
3. Agent X 改一个只有自己用的包，只有 X 下一轮看到变化。
4. X 想改 X、Y 共用的包被拒，错误写明复制做法。
5. 底座会话的修改被批准后长出局部 Agent，「留下」后进名册。
6. 建 Space（两个全局成员、一个局部成员），普通会话列表看不到 Space 的会话。
7. 协调 Agent `assign_task` 给冷的 Worker：看板多一条、Worker 被叫醒跑完、协调 Agent 收到「做完」通知，通知里带未完成任务。
8. Worker 给另一个 Worker 发消息，对方正在跑：两步之间插入。
9. 用户停止一个 Worker 后，来一封新信它被叫醒。
10. 连续两次失败后不再叫醒；用户发一条消息后恢复。
11. Worker 发一条看板通知，另一个正在跑的 Worker 下一步看到它；空闲的不被叫醒。
12. 假的 webhook 来源收到一条带正确签名的事件：存进 `events.jsonl`、协调 Agent 被叫醒、正文带 `<external_event>` 和不可信那一句；同一事件再来一次不重复投递。
13. `reply_external` 回复一条飞书事件（桩）：状态从发送中到已发；允许回复关着时被拒。
14. 归档 Space 后投递被拒、局部成员停住；取回后恢复；删除后局部 Agent 从名册消失，它们的会话被归档、不再调度、在任何列表里都看不到（真正删除会话文件等通用的删除会话功能）。
15. 有旧的自进化成果时，升级后名册里有「我的 Agent」，底座回到内置。
16. 两个 Agent 的 harness 同时装着，一个起不来，另一个和底座照常运行。

## 第四部分：报告

写到 `tmp/reports/space-j.md`：每项过或不过、证据（测试名、日志位置）；第二部分的结果；没覆盖的项和原因。

## 批 3–5 之后补充（主会话）

- 已有测试能证明的项，直接引用（写测试名和文件），不重复写；只给没有覆盖的项新写 `acceptance` 测试。已知覆盖：`packages/core/runtime/src/space-e2e.test.ts`（真实 Host：冷 Worker 用自己的 harness 和模型、派活、看板通知、各类会话的工具列表）；B 包「只有底座时请求逐字节不变」的测试（第 1 项）；D2 的 `agent-launch.test.ts`、`plugin-manager/src/test/agents.test.ts`、`migrate.test.ts`（第 3、4、5、15、16 项）；`scripts/test/plugin-edit-process.test.mjs` 第 15 项（底座修改长出 Agent，进程级）。先读各报告 `tmp/reports/space-*.md` 再判断。
- 加三项：
  17. Space 会话只读：归档后用户给协调会话或成员会话发消息被拒、错误写明原因；取回后能发；被移除成员的会话被拒；普通会话不受影响。
  18. Space 有 git 工作目录时，第一个 Worker 用原目录，第二个 Worker 自动开工作树（cwd 是工作树目录），非 git 目录不开。
  19. Host RPC `sessions.create` 带全局 Agent 的 `agentId` 能建会话并归给它；局部 Agent、不存在的 Agent 被拒并写明原因。
- 第二部分再加：`pnpm check:service-access`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:home-layout`、`pnpm check:core-events`。跑 `pnpm test:scripts` 前先 `sh tmp/build-lock.sh pnpm --filter @actspace/agent-cli build`。
- 第一部分的文档同步把批 3 加的东西也写进去：只读准入、工作树端口、投影封存后追加、统计按 Agent、RPC `agentId`；V1-02 第 9 节、V1-03 的「要改的地方」按实际代码更新。
- 测试夹具、计数类的小问题可以直接修并写进报告；产品代码问题仍报主会话。
