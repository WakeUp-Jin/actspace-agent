# 外部引擎 Agent：Claude Code 与 Codex

## 目标

按 [外部引擎 Agent 设计规范](../../../design-docs/多智能体协作/agent-space-外部引擎Agent.md) 做完全部内容：名册里两个固定的「临时」Agent、驱动、外部引擎运行器、`actspace` 命令和本机入口、两个插件工具换到同一套驱动、第 14 节的保护、第 17 节的界面。

## 必读

- 设计规范全文，尤其第 2、4–11、14、17 节。界面视觉以 [demo](../../../design-docs/多智能体协作/external-engine-agent-demo.html) 的「甲」为准。
- 规则：仓库根 `AGENTS.md`、`docs/ORCHESTRATION_GUIDE.md`。
- 各包自己的文件（A、B、C 是契约，写到接口和测试；D、F 是分工，写在本文件）。

## 范围

- 包含：设计规范第 15 节表里的每一行，和第 17 节六项。
- 不包含：第 18 节「以后再做」；用户身份能用的命令；Windows 上的实机验证（代码照规范支持命名管道，不验）。

## 执行模式和执行者

编排模式。主会话只派活、跑验证、看报告、写进度和决策，自己不写实现。

| 执行者 | 包 | 怎么启动 |
| --- | --- | --- |
| Codex（GPT-6.1 sol） | A（high）、B（xhigh）、C（xhigh）、H 的 Electron 实机验收 | `hc run --bg`，交互式、完全访问，命令见下 |
| Claude Opus 5.5 | D、F | Agent 工具，类型 `opus-worker` |
| Claude Sonnet 5.5 | 批 0 骨架、G 文档同步和 history | Agent 工具，类型 `sonnet-worker` |

```sh
export PATH=/Users/wakeup-jin/.nvm/versions/node/v22.23.4/bin:$PATH
export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897
hc run --bg --name ee-<包> --cwd <仓库根> codex --dangerously-bypass-approvals-and-sandbox --disable hooks \
  -m gpt-6.1-sol -c model_reasoning_effort=<high|xhigh> \
  "先读 AGENTS.md 和 docs/exec-plans/active/20261207-external-engine-agent/README.md「共同规则」，再读你的包文件并照做。报告写到 tmp/reports/ee-<包>.md，做完或卡住时用 hc send <主会话终端> 告诉主会话。"
```

## 工作包

| 包 | 做什么 | 执行者 | 写法 | 文件 |
| --- | --- | --- | --- | --- |
| 0 | 建四个新包的空壳，装依赖，重新生成锁文件和构建图 | Sonnet | 步骤 | 本文件「批 0」 |
| A | `AgentRecord` 的 `engine`、`engineModel`、`origin: builtin`；名册写入两个固定 Agent、拦住改和删 | Codex high | 契约 | [a-roster.md](a-roster.md) |
| B | 驱动：接口、找命令、取模型、Claude Code 和 Codex 两个实现 | Codex xhigh | 契约 | [b-driver.md](b-driver.md) |
| C | 本机入口、`actspace` 命令和打包、Space 操作抽成共用、直接记交付、用命令的角色文字和手册 | Codex xhigh | 契约 | [c-entrance.md](c-entrance.md) |
| D | 运行器和接线、插件工具改装、第 14 节的保护 | Opus | 分工 | 本文件「D」 |
| F | 桌面端界面（第 17 节） | Opus | 分工 | 本文件「F」 |
| G | 同步说明文档、界面规范、history | Sonnet | 分工 | 本文件「G」 |
| H | 全量检查和 Electron 实机验收 | Sonnet + Codex | 清单 | [h-acceptance.md](h-acceptance.md) |

批次：

```
批 0：骨架（Sonnet）
批 1：A、B、C 同时做（三个 Codex）
批 2：D、F 同时做（两个 Opus）
批 3：G、H；问题按文件归属退回原执行者
```

每批结束，主会话：跑每个包写明的验证命令，只看结尾；全过就不读代码，只看报告里「和包文件不一样的地方」，合理的写进决策记录；有失败把输出发回原执行者（Codex 用 `hc send` 续同一个会话）；同一处退回两次还不过，主会话再看代码。然后重新生成共用的生成文件、本地提交这一批。全部做完才推送、开 PR。

## 为什么这样分

- A、B、C 互不依赖，文件不重叠，边界和对错都能用测试说清，交给 Codex。新包的空壳在批 0 建好，三个 Codex 都不碰锁文件。
- 运行器和插件工具改装用同一份记录写法，是一条依赖链，放进 D。它要跨包找接口（`agent-factory`、子智能体管理器、自动审批、审批通道），交给 Opus。
- F 只依赖 A 的字段和 B 的驱动（主进程直接调 `detectEngine`、`listModels`），和 D 同批。插件页的旧设置由 D 在插件清单里删，F 只确认页面。

## 批 0：骨架

新建四个包，目录名等于包名去掉 `@actspace/`：

| 包 | 目录 | 归谁实现 |
| --- | --- | --- |
| `@actspace/engine-driver` | `packages/external-engine/engine-driver` | B |
| `@actspace/engine-runner` | `packages/external-engine/engine-runner` | D |
| `@actspace/local-entrance` | `packages/local-entrance/local-entrance` | C |
| `@actspace/actspace-cli` | `packages/local-entrance/actspace-cli` | C |

1. 照 `packages/subagent/subagent-codex` 复制 `package.json`（只留 `.` 导出，开发依赖写 `@types/node`、`typescript`、`vitest` 的 `catalog:`）、`tsconfig.json`、`tsconfig.build.json`；`src/index.ts` 写 `export {};`；`README.md` 一行说明加验证命令（按 `pnpm test:package-readmes` 的要求）。依赖先按下表加，执行者以后缺依赖时停下报告，由主会话装：

   | 包 | 依赖 |
   | --- | --- |
   | `engine-driver` | 无 |
   | `local-entrance` | `@actspace/cordis-adapter`、`@actspace/shared` |
   | `actspace-cli` | 开发依赖 `esbuild: 0.28.2`（和根 `package.json` 同版本） |
   | `engine-runner` | `@actspace/engine-driver`、`@actspace/local-entrance`、`@actspace/tool-space`、`@actspace/cordis-adapter`、`@actspace/agent`、`@actspace/shared` |
   | 现有 `tool-space` | 加 `@actspace/local-entrance` |
   | 现有 `desktop` | 加 `@actspace/engine-driver` |

2. `pnpm install`（带代理），`node scripts/generate-desktop-build-graph.mjs`、`node scripts/generate-plugin-loader.mjs`、`node scripts/generate-shared-modules.mjs` 有变化就重新生成。
3. 验证：`pnpm check:packages`、`pnpm check:desktop-build-graph`、`pnpm test:package-readmes`、`pnpm test:package-boundaries` 全过；四个包 `pnpm --filter <包> typecheck` 通过。
4. 建 `tmp/build-lock.sh`：用 `mkdir tmp/.build-lock` 抢锁、拿不到每秒重试、退出时删掉，再执行传入的命令。

## D：运行器和接线（Opus，分工）

能改：`packages/external-engine/engine-runner/**`、`packages/core/runtime/src/harness/agent-factory-plugin.ts` 及其测试、`packages/subagent/{subagent,subagent-codex,subagent-claude-code}/**`、`packages/space/tool-space/src/`（只加 `add_member` 的可用性检查，和 `renderRosterSummary` 里显示 `engine`）、手动压缩、编辑重发、被动自进化、Harness 工程师列表各自所在的文件（找到后在报告里列出）。

做什么：
1. **分流。** `agent-factory` 的名册视图加 `get`；`runFactory.create` 看会话所属 Agent 的 `engine`，有就交给运行器，驱动不可用时这一轮失败并写明原因（规范第 5 节）。
2. **运行器**（规范第 7–9、11 节）：取输入、按 `engineModel` 启动驱动、接上旧会话并用插件事件记下外部会话编号和记录路径；把驱动的事件分成步写进日志（顺序按日志校验，`request/header` 的时间写真实的，没有提示词和工具两条记录）；文字增量走实时通道，消息编号和最后写的助手消息一致；工具结果截断到 2000 字并在最后一行写「（输出已截断，只留前 2000 字）」、记录文件路径、调用编号，结构化详情里也带；两步之间取信箱和中途插入，用 `steer` 发；引擎说做完了再看一次信箱；停止时 `interrupt`，2 秒后 `close`。
3. **提示和命令环境**：角色文字和手册取 C 导出的那一份；每轮向 `local-entrance` 要口令，环境变量放 `ACTSPACE_ENTRANCE`、`ACTSPACE_TOKEN`、`ACTSPACE_NODE=process.execPath`，`PATH` 前面加 `cliBinDir`；一轮结束作废口令。
4. **权限和审批**：按规范第 11 节翻译权限模式；审批先写 `tool/call` 再走现有审批通道（先例 `packages/core/runtime/src/harness/evolution-approval.ts`），「替我审批」先交 `reviewSessionAction`；只给同意一次和拒绝。
5. **读引擎记录免审批**：按规范第 8 节，只放精确路径，三种会话可读。
6. **插件工具**：`agent_claude_code`、`agent_codex` 换到驱动上，开子会话按同一份记录写法写，按子智能体管理器的 ChildLoop 四个方法包一层；权限跟会话；删掉插件清单里的旧单独设置；模型用名册里同一个 Agent 的 `engineModel`。旧的进程代码（`packages/subagent/subagent/src/external-cli.ts` 和两个 `backend.ts`）删掉，不留两份。
7. **保护**（规范第 14 节）：手动压缩和编辑重发对引擎会话返回一句清楚的话；被动自进化跳过这两个 Agent；Harness 工程师列表不列它们；`add_member` 拉不可用的引擎 Agent 返回清楚的错误。

验证：`engine-runner` 的测试用 B 的假 CLI（`packages/external-engine/engine-driver/src/test/fixtures/`）跑：一轮完整写出的日志过日志校验器；插入、停止、审批（三种权限模式）、截断详情、口令作废各一条；`agent-factory`、子智能体、各保护点改动处的已有测试全过，并各加一条引擎会话的用例。`pnpm --filter @actspace/engine-runner test`、`pnpm --filter @actspace/runtime test`、`pnpm --filter @actspace/subagent test`。

## F：桌面端界面（Opus，分工）

能改：`apps/desktop/src/**`（不含 D 的文件）。

做什么：按规范第 17 节和 demo「甲」实现六项。官方标志用 demo 里内联的 Lobe Icons `claudecode-color`、`codex-color`（MIT，注明来源）。主进程直接调 `@actspace/engine-driver` 的 `detectEngine`、`listModels` 给名册详情用；改模型走名册已有的更新接口，只传 `engineModel`。引擎会话的输入框不显示模型切换、思考开关和「+」菜单里的「上下文」。插件页只确认旧设置已随 D 消失。文案按 [文案与状态表达规范](../../../design-docs/frontend/front-文案与状态表达规范.md)，不写解释性小字。

验证：`pnpm --filter @actspace/desktop typecheck`、相关组件测试；`pnpm check:frontend-tokens`、`pnpm check:ipc-channels`、`pnpm check:renderer-bridge`；浏览器里用假数据截图六项浅色和深色，交主会话。

## G：文档（Sonnet，分工）

能改：`docs/**`、各新包和改过的包的 `README.md`。规范第 15 节最后一行列的文档同步；第 17 节的规则写进 [Space V1 界面规范](../../../design-docs/多智能体协作/front-space-V1-界面规范.md)；设计规范状态改成已实现；删 demo 前问用户；写 history。验证：`pnpm check:docs`、`pnpm test:package-readmes`。

## 共同规则

写进每个执行者的任务说明。

1. 只改自己包「能改」列出的文件。要改别人的文件时停下，在报告里写明改什么、为什么。
2. 契约以 A、B、C 的包文件为准；不够用时不在自己包里另造一份，报告给主会话。
3. 生成文件只由主会话在批次之间重新生成：`pnpm-lock.yaml`、桌面构建图、`plugin-loader`、`shared-modules`、契约矩阵。批 1、批 2 的执行者不运行 `pnpm install`。
4. 会写别的包 `dist/` 的构建（如 `pnpm build:deps`）用 `tmp/build-lock.sh <命令>` 跑；只构建、测试自己的包不用。
5. 别人的文件报错不修。过一会儿重跑；还错就写进报告。
6. 不提交、不推送、不改本计划。
7. 命令输出只看结尾或失败的部分。
8. 不跑用户的钩子：启动 Claude Code 或 Codex 做真实测试时，带上 B 里关钩子的参数。
9. 交回四样：改了哪些文件；跑了哪些验证、结果；和包文件不一样的地方及原因；没做完的部分。

## 验证方式

每包写在自己那里。全部做完：`./scripts/ci.sh` 全过；H 的清单逐条通过。

## 进度记录

- 2026-12-07：设计规范第 17 节定稿（六项选「甲」），计划写成，用户确认按建议执行。
- 2026-12-07：批 0 骨架提交 772cccc9。批 1 A、B、C（Codex）做完，批间重建并重新生成 plugin-loader、shared-modules、actspace-docs，提交 94ca5e28；B 真机 Claude、Codex 各两条通过，`actspace --version` 用 Electron 跑中位数 45 ms。批 2 D、F 已派出（Opus）。

## 决策记录

- 2026-12-07：A、B、C 用契约写法交给 Codex，只写接口、能改的目录和测试，不写逐步说明（用户同意，为省 token）。
- 2026-12-07：轨迹页对引擎没给的请求详情沿用现有空状态，不按 demo「甲」改成「—」。
- 2026-12-07：插件形式用名册里同一个 Agent 的 `engineModel`。
- 2026-12-07：A 可改 `packages/util/shared/src/space/common.ts`，只加错误码 `BUILTIN_READONLY`。协调 Agent 看到的名册摘要由 `packages/space/tool-space/src/texts.ts` 的 `renderRosterSummary` 生成，显示 `engine` 改由 D 做。`agent.json` 里新字段不合法时跳过这条并记日志，旧的坏记录仍按现有做法拒绝启动。
- 2026-12-07：主目录布局加 `run/`（本机入口的套接字），主会话改 `home-layout.ts`、测试和目录布局文档。`runtime` 加依赖 `@actspace/local-entrance`。
- 2026-12-07：B 真机发现用户 PATH 里先找到的是坏掉的 Homebrew `codex`。`detectEngine` 改成按 PATH 顺序逐个试 `--version`，取第一个能跑的。
- 2026-12-07：D 的偏差都接受：
  - 外部会话编号和记录路径写在 `request/header` 的 `engine` 字段，不另加插件事件，因为日志校验器对事件种类有固定清单。
  - 同一会话第二轮，调用编号撞了就加这一轮编号的前缀。
  - 插件形式的审批出现在派任务的主会话。
  - `agent-factory` 提供 `external-engine.availability` 服务给 `add_member`，`manifests.ts` 跟着声明。
  - 免审批读的登记表只在内存里，应用重启后要再跑一轮才重新登记。
- 2026-12-07：F 的偏差都接受：
  - 引擎会话的状态行去掉统计胶囊和上下文圆环。
  - 加成员弹窗列出名册里全部 Agent，已在 Space 里的置灰。
  - Space 设置里，引擎成员的模型显示成只读文字。
  - 斜杠菜单只留 /review 和 Skills；侧边对话入口对引擎会话隐藏。
- 2026-12-07：插件旧单独设置在 shared `settings.ts` 和桌面端的残留交给 F 清掉。
- 2026-12-07：G 发现「子 Agent」面板对两个插件形式还是旧样子，没有按规范第 12 节看子会话的过程。不留到以后：H 验收结束后交给 F 补，再复查 E14。`space-panel-stats` 日期用例是测试数据把「今天」写死成 12-06，与本次无关，主会话顺手改成取当前时间。免审批读登记表重启清空登记进技术债。
- 2026-12-07：Electron 实机验收（Codex）11 过 4 不过。处理：
  - E11：Codex 在 `workspace-write` 沙箱里删工作目录和 `/tmp` 的文件不会来问，和设计表一致；清单改成删沙箱写不到的文件，补测通过。
  - E13：引擎会话把编辑重发入口直接隐藏，后端仍有拒绝保护。接受，清单跟着改。
  - E15：现有统计对没有价格的模型写「未知」，设计规范第 15 节第 8 行误写成「未定价」，改设计规范和清单，不改界面。
  - E5/E12 结束后界面 live 状态不收尾：运行器没发 `run-state` 结尾和 `tool-finished`，补上，提交 a984fe3c。
  - E6 不是缺陷：验收时那句话还在消息队列里，没点「↳ 引导」，普通会话也一样按下一轮发。复查时先点引导。
  - E14 子 Agent 面板：交 Opus（F 的后续）按第 12 节补成能看子会话过程，提交 eb612e3c；模型只在 client 读一份。
- 2026-12-07：复查 E5、E10、E12、E14 通过（收尾 4–89 ms，不用刷新）。E6 点引导后两次都进同一轮，但第一次 Claude 没回答插入的问题；E10 第一次 `actspace` 连不上入口、引擎重试成功。两件交 Opus 查根因。
- 2026-12-07：E6 根因是 Claude CLI 把工具结果之后才到的输入排到当前 `result` 之后另起一段，驱动一收到 `result` 就结束了。驱动在有未确认引导时等最多 400 ms 的 `system init` 再决定，提交 f04a3537。E10 是 Codex `workspace-write` 沙箱挡本机套接字（设计规范核实项 5 已写），引擎带提权重试时按 `actspace` 前缀自动同意；不放开沙箱网络，只把报错改成「被沙箱拦住，申请放开沙箱权限重试」，提交 19a1befd。
- 2026-12-07：第二次复查 E6 两种时机（工具运行中、工具结果后才引导）都在同一轮回应，E10 首次报错文字正确、重试后交付成功。Electron 清单 E1–E15 全部通过，E16 留给用户听。
