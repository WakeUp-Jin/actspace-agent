# D 文档和验收（步骤计划，Sonnet，批 4）

先读 `AGENTS.md`、本目录 `README.md`、[界面规范](../../../design-docs/多智能体协作/front-space-V1-界面规范.md)、`tmp/reports/space-front-{b,c1,c2}.md`。

## 第一部分：文档同步

1. `docs/design-docs/多智能体协作/front-space-工作台设计.md`：按 [接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 6 节改。
   - 作废的条目（D1、3.1 职责表、Space 记忆、D18/D19/D23）标「已作废」，写一句原因。
   - 要改的条目（D9、D12、D14、D25、D26、D28、D31）改成现在的做法，并链到界面规范的对应节。
   - 文中的 Actor 改成 Agent。
2. 接口与界面清单的状态行改成「已实现（本计划），Electron 实机验收见 history」。V1-01 总览、专题 README 的状态行同步改。
3. `docs/design-docs/frontend/` 下这次碰到的规范，按 C1、C2 报告里「和规范不一样的地方」逐条改：工作台布局、右侧面板、中间消息区、子 Agent 与后台任务、设置页、左侧会话栏（C2 已改，只核对）。只改有出入的句子。
4. `docs/FRONTEND_VERIFICATION.md` 里 `?mock=space` 那一行：核对打开方式和覆盖的界面。
5. 跑 `pnpm check:docs`，要通过。

## 第二部分：全量检查

按顺序跑，输出写 `tmp/space-front-d-<命令>.log`，只看结尾：

```sh
pnpm typecheck
pnpm test
sh tmp/build-lock.sh pnpm --filter @actspace/agent-cli build
pnpm test:scripts
pnpm lint
pnpm check:docs
pnpm check:packages
pnpm check:ipc-channels
pnpm check:renderer-bridge
pnpm check:frontend-tokens
pnpm check:frontend-theme
pnpm check:secrets
./scripts/ci.sh
```

期望：全部通过。测试夹具、计数类的小问题可以直接修，写进报告；产品代码的问题记下命令、测试名、报错前 20 行，报给主会话，不自己修。

## 第三部分：浏览器 mock 验收

起渲染层开发服务（见 `docs/FRONTEND_VERIFICATION.md`），打开 `?mock=space`。每项在浅色、深色、窄屏（宽 390）各截一张，放 `tmp/screens/d/`，文件名带项号。对照终版 demo 和界面规范。

1. 左栏：Space 分区、「等你决定」数、已归档入口；普通会话里属于 Agent 的那一行，行首是它的头像。
2. 新建会话：默认是普通会话，可以选一个全局 Agent；选了以后输入框提示写着「对 X 说…」。
3. 新建 Space 弹窗：名字、说明、工作目录、成员。
4. 顶部标签栏：协调 Agent 在最左；有溢出菜单；状态点。等推送来一条消息时，星点只在顶部标签之间飞，右栏没有任何飞行或箭头动画。
5. 协调 Agent 的对话：信、结果通知、提醒卡、外部事件和对外回复、留下卡、订阅提议卡。
6. 成员的对话：头部（名字、状态）；局部 Agent 的头部一直有「留下」；worktree 灰行。
7. 输入区：状态胶囊、审批托盘；模型入口只有一个。
8. 右栏：动态、看板、成员、库四个标签，加上会话面板。切换标签时，会话面板跟着换。
9. Space 名菜单：说明、设置、归档、删除。设置页的四节都要看：基本（失焦自动保存）、订阅（按来源生成的表单，webhook 密钥只显示一次）、成员、归档与删除。
10. 订阅提议：「同意」打开已填好的表单，保存后变成一条订阅；「拒绝」直接结束。
11. 归档：确认框列出正在跑的 Agent；归档后是只读条，没有「去说」，可以取回。删除：确认框列出会一起消失的局部 Agent 和库文件。
12. 名册：「我的 Agent」排第一；详情页的配置只读；新建、编辑；删除前列出影响；能在它下面新建会话。
13. 普通会话长出 Agent：起名，头部常驻，「留下」。
14. 自进化页：按 Agent 筛选后，列表、历史、顶部数字都跟着变。
15. 全局设置「来源账号」：新建、编辑、删除；生成的密钥只显示一次。
16. 加载中和读取失败：如果 mock 能制造就截图，不能就写「没覆盖」。
17. 全部界面文字里没有「Worker」「Actor」：用 grep 查渲染层源码，再看截图。

## 第四部分：Electron 实机验收

照 agent-desktop 技能驱动开发版 Electron（`pnpm dev` 或 `docs/FRONTEND_VERIFICATION.md` 写的方式），用真实数据，模型用本机已配好的连接。

1. 建一个全局 Agent，在它下面新建会话，发一句话，确认回复正常、左栏行首是它的头像。
2. 建一个 Space，拉进这个 Agent，对协调 Agent 说一件需要派给它的事。确认这几件事：
   - 看板多出一条任务；
   - 星点从协调 Agent 的标签飞到成员的标签；
   - 成员跑完以后，协调 Agent 的对话里有结果通知；
   - 成员标签上出现「有结果」点，打开这个标签后点消失。
3. 归档这个 Space，再取回；在归档期间发消息被拒，界面写明了原因。
4. 自进化页：切换 Agent 筛选。
5. 设置页：打开「来源账号」（不填真实密钥，只看界面）。

每步截图放 `tmp/screens/d-electron/`。卡住的步骤写清卡在哪，不绕过。

## 第五部分：报告

写到 `tmp/reports/space-front-d.md`，内容：
- 每项过或不过，附证据（截图路径、日志位置）；
- 第二部分的结果；
- 没覆盖的项和原因；
- 「给用户晚上手动验收的清单」：10 条以内，每条写怎么打开、看什么。
