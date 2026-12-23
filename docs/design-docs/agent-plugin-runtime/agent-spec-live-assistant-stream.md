# 流式输出只走实时通道：assistant/chunk 不再持久化

> 管模型流式输出从 Agent Loop 到界面的两条路径（持久事实与实时片段）的边界，以及每个持久事件在投影、校验、IPC 上的开销约束。事件词汇见[事件模型](agent-spec-dsh-event-model.md)，投影架构见[Runtime Projection](agent-spec-runtime-projection.md)。

## 1. 为什么改

下面是改造前的样本。2026-11-05 在当时承载 Runtime 的桌面主进程用 CDP 采样，观测一次约 60 秒的运行。现在 Agent 循环在本机服务进程中运行，复测时看 `service`，见[堆采样说明](../../tools/heap-monitor/README.md)。

| 指标 | 数值 |
|---|---|
| 主进程累计分配 | 约 11.5 GB |
| 主进程 JS 堆峰值 | 约 1 GB（锯齿式反复回收） |
| 跑完后主进程常驻堆 | 307 MB |
| 性能面板总内存峰值 | 1921 MB（主进程约 1.2 GB，界面进程约 0.65 GB） |

分配来源：

- 58%：投影注册表。每个 `assistant/chunk` 都让 `requestContext` 投影产生新状态，注册表对约 0.9 MB（随对话增长）的 view 做一次 JSON 校验加 `JSON.parse(JSON.stringify())` 深拷贝。
- 17%：日志校验。上下文插件的两个事件规则声明了 `validateRelations`，每次写入都从磁盘读出整段会话历史拼成 `previous`，但规则本身只看当前事件。写盘前 `storage.ts` 又按同样条件再读一遍。
- 跑完后的 307 MB：`DesktopRuntimeRegistry` 的 512 条实时事件缓冲，每条都带一份上下文副本；它的读取方法 `replayLiveEvents` 没有调用方。
- 界面进程：每个 chunk 的 `journal-update` 都携带整份 `requestContext`，33ms 一批经 IPC 结构化克隆。

根因是旧版把每个流式片段都作为 `assistant/chunk` 事件追加到会话日志，约占该样本事件的 97%。校验、投影、持久化和 IPC 的工作量都随片段数放大。这次改造参考了外部 DeepSeek Harness 的 v2 格式，将实时片段与持久事实分开。原研究笔记在该项目的 `2026-08-31-live-assistant-stream-frames.zh.md` 和 `2026-09-01-v2-embedded-assistant-streams.zh.md`。

## 2. 两条路径

| | 持久事实（Journal） | 实时片段（不落盘） |
|---|---|---|
| 内容 | 最终输出写 `assistant/message`，进入重试的尝试写 `llm/retry` | 正文、思考和工具参数的增量 |
| 生命周期 | 永久，冷读、重放、统计、模型历史都以它为准 | 只在服务进程的内存里、当前调用期间存在 |
| 去向 | 接纳、进入持久化队列后可发 `journal-update`。落盘进度独立确认 | `emitLive` → 服务的会话事件 → 桌面主进程的 `FixedRendererStreamAdapter` → `agentStream` IPC；`llm/chunk` hook 不变 |
| 断线后 | 按 seq 重读 | 服务的实时底稿（§5）补回当前调用 |

规则：

- 新会话不写 `assistant/chunk`。Agent Loop 仍按片段调用 `emitLive` 和 `llm/chunk` hook，只删掉 `session.append`。
- 持久路径不依赖实时片段推断任何事实；实时片段也不推进 journal cursor。
- 一条 `journal-update` 发往界面前，先冲刷实时通道里已经排队的片段，保证定稿消息不会跑到它之前的片段前面（`fixed-renderer-ipc.ts` 里已有的规则，保留）。

## 3. assistant/message 新增 firstTokenAt

- 字段：`firstTokenAt?: string`，ISO 时间。取这次调用里第一个内容非空的片段（正文、思考或工具参数增量，与原来「首个非空 chunk」口径一致）到达 Agent Loop 的时间。
- 所有 `finishReason`（完成、失败、中断）都写；一个片段都没收到时省略。
- 字段是附加的，`assistant/message` 的 `eventVersion` 保持 1；codec 只在字段存在时校验它是合法时间字符串。
- 计时的读取方一律先读 `firstTokenAt`，没有时才从旧会话的 chunk 补算：`session-projection/src/facts.ts` 的 `activity.timing`（TTFT / TPS），`session-controller.ts` 历史窗口里的补算，轨迹 `builder.ts` 的单条消息计时。

不做：不在消息里嵌入逐片段的流记录（DeepSeek 的 `AssistantStreamRecord[]`）。当前没有任何消费方需要逐片段重放；以后需要再加字段，不冲突。

## 4. 失败、中断与崩溃

- [Agent Loop](../../../packages/core/agent-loop/src/loop.ts)仅在没有非空正文、推理或工具参数增量（包括未向界面投影的私有参数）、未中断且策略允许时重试。失败的尝试写 `llm/retry`，等待结束后写 `llm/retry-started` 再开新请求。等待期间取消会直接结束 Step。
- 流返回失败或中断且无需重试时，写入 `finishReason` 为 `failed` 或 `aborted` 的 `assistant/message`。保留已累积内容，过滤未完成的工具调用。
- 应用在消息写入前崩溃：这次调用已输出的文字不进入持久记录，恢复流程照旧补一条空内容、`recovery: "outcome-unknown"` 的消息。这与改动前的实际结果相同（改动前 chunk 虽在盘上，但没有代码用它重建消息）。实时片段不是预写日志，不做定期落盘。

## 5. 实时底稿

服务为每个会话保存「当前运行里还没定稿的输出」，供客户端重新接上时补回。下面几条写的数据和清理规则没变；2026-12-13 服务独立（#153）之后，底稿从桌面主进程搬到了服务里，主进程改成经协议读。

- 内容：按 `messageId` 分组的正文与思考文本（`kind` + 累积文本），外加当前 `runId` 和单调递增的 `revision`（每接受一个片段加一）。
- 清理：某个 `messageId` 的 `assistant/message`（任何 `finishReason`）写入日志后删掉这一组；运行结束时整份删除。底稿只覆盖未定稿的输出，已定稿的内容一律从日志读。
- 发给界面的实时片段帧带上它包含的最后一个 `revision`。
- 取底稿：桌面主进程订阅会话（`sessions.observe`）时拿到快照里的 `output.revision`，再按页读 `sessions.output`，读到这个 revision 为止（`apps/desktop/src/main/remote-hosts/observations.ts` 的 `readBaseline`）。订阅完成之前到达的事件先缓存，底稿发给界面之后再放出，重复的帧由界面按 `revision` 丢掉。
- 界面侧的「恢复运行」（渲染进程重载、窗口重开、远程会话重新观察）：
  - 先缓存这个运行的实时片段；
  - 拿到底稿后把它作为起点；
  - 丢掉 `revision` 不大于底稿的帧，之后的帧照常追加。

  恢复运行不再忽略实时片段，也不再从日志 chunk 拼进行中文本（删除 `chat.ts` 的 `includePendingChunks` / `projectPendingChunks`）。
- 本机服务和远程服务是同一份代码（`HostLiveOutput`）：定稿清组，带 `revision`。主进程对两者走同一条读取路径，界面侧逻辑相同。
- 内存上界：只有未定稿的文本，定稿即释放。

实现约定：

- 底稿类是 `LiveOutputBuffer`（`packages/util/shared/src/runtime-v2/live-output.ts`），服务里由 `HostLiveOutput`（`packages/host/agent-host/src/live-output.ts`）包一层使用。
  - `revision` 全局单调，跨会话、跨运行不归零，所以运行切换后旧帧也能按它截断。
  - 每段带产生它的请求 `requestId`（旧版远程 Host 不带），轨迹按它把文字放进占位行（§6）。
  - 过长的单个增量按 8192 字拆成多片，每片一个 revision。
- 桌面通过 `sessions.liveOutput({ sessionId })` 读取底稿。本机与远端会话都能取。已有观察可复用，否则[观察端](../../../apps/desktop/src/main/remote-hosts/observations.ts)临时发起 `sessions.observe` 并在读取后释放。没有当前输出时返回 `null`。界面用 `live_output_baseline` 恢复同一运行的文字。
- 远程协议：`sessions.output` 的参数从 `offset` 改成 `afterRevision`，返回 revision 大于它的片段（每页最多四片）和 `next`。页按 revision 定位，两页之间有消息定稿也不会错位。这是不兼容改动，桌面端、Web 端与远程 Host 要同版本。
- 恢复运行的界面合并：消息定稿后，日志里出现同一运行、同样内容的块，实时块就不再显示（`transcript.ts` 的 `recoveredLiveBlocks`，与 Web 端一致）。
- 桌面同 run 远端重连 reset 时，`LiveRunStore` 另保留本机已经完成的思考及计时；与 durable / 底稿匹配时去重。仅装饰当前 run，不写 Journal、不跨 run、不根据消息完成时间推算历史用时。待审批工具的真实输入来自 indexed `sessions.tool` / `tool/call.args`，不在未定稿文本底稿里恢复。
- 桌面观察端创建 `FixedRendererStreamAdapter` 时传入 33 ms 合并间隔。这里控制发往界面的频率，日志不会因此新增分片事件。

## 6. 子 Agent 面板与轨迹

- **子 Agent 面板**通过 `getSubAgentTranscript` 查看子会话投影。[桌面适配器](../../../apps/desktop/src/main/remote-hosts/panels.ts)拼接 `sessions.page` 返回的日志窗口，没有读取 `sessions.output`。投影函数支持可选底稿参数，但当前面板未传入，未定稿文本不能靠这个入口取得。
- **轨迹视图**：结构不变，仍然是定稿层加流式层。
  - 定稿层仍由日志构建。有 `request/header`、还没被 `assistant/message` / `llm/retry` 结算、所在轮次也没有 `turn/end` 的请求，生成一条占位记录。实时运行已报出这个请求的 `messageId` 时，占位的记录 id 与定稿消息相同，定稿后这一行不换 id；没报出时 id 用 `request:<requestId>`。
  - 流式层的数据源从「日志 chunk」换成界面进程里该会话的实时运行状态（正文、思考、正在流式生成的工具调用），按 `llmCallId`（即 `requestId`）归组后填进占位（`requestOutputs`，`@actspace/client/live`）。
  - 子会话轨迹读子会话的实时运行状态。
  - 旧会话里已定稿消息的 chunk 仍由 builder 合并（`sourceSequences`、首 token 回退），它们不会再处于「正在输出」。

## 7. 每个持久事件的开销约束

chunk 移出日志后，工具调用、请求头等事件仍会走同一条路径，以下约束适用于所有事件：

1. **投影对无关事件返回原状态。** 投影的 `apply` 遇到不影响自己的事件，必须返回同一个引用。注册表靠引用判断是否变化，不变就不算 view、不复制、不推送。
   - [上下文估算](../../../packages/util/shared/src/context-estimate.ts)使用 `contextEstimate`。系统提示、工具定义、请求模型、补充内容和 Surface 等会影响估算。状态变化时才更新投影自己的 `throughJournalSeq` 和 `updatedAt`，会话整体水位可以继续前进。
2. **注册表不深拷贝 view。** 变化的 view 深冻结后共享，`assertJson` 校验保留；去掉 `detached` 里的 `JSON.parse(JSON.stringify())`。下游不得原地修改投影值，冻结会让违规写入直接报错。
3. **IPC 只带变化的公开投影。** `journal-update.values` 取本次变化的值，排除 `surface`、`tools` 和 `updatedAt`。关联工具可用独立的 `tool` 字段传送。详见[会话控制器](../../../packages/core/runtime/src/session/session-controller.ts)。
4. **关系校验只在需要时读历史。**
   - 事件规则要读历史，必须在 codec 上显式声明 `readsHistory: true`，校验器和 JSONL 写盘前的检查才会物化 `previous`。
   - 没声明的规则访问 `previous` 直接抛错，不静默给空数组。
   - 上下文插件的两个规则只检查当前事件，不声明。
5. **删除无调用方的实时事件缓冲。** `DesktopRuntimeRegistry` 的 `#eventBuffer` 与 `replayLiveEvents` 一并删除。
6. **删除只为 chunk 存在的快速路径**，新会话里这些路径不会再被触发：
   - 主进程 `LiveEnvelopeBatcher`；
   - 渲染进程 `desktop-session-bridge` 的 chunk 排队；
   - `session-store` 的 `onlyStreamChunksSince` 复用；
   - 轨迹 `live.ts` 从 chunk 拆流式层的部分。

## 8. 旧会话兼容

- 不迁移、不改写已有会话文件。`assistant/chunk` 的 codec 保留在注册表里，只读不写。
- 读取方对旧数据保留的处理：
  - 历史窗口照旧剔除已定稿消息的 chunk；
  - 计时缺 `firstTokenAt` 时从 chunk 补算；
  - 轨迹 builder 合并已定稿消息的 chunk。
- 旧会话不会处于「正在输出」，所以 §5、§6 的实时路径与它们无关。
- 崩溃留下的孤儿 chunk（没有同 `messageId` 的消息）不再被当作进行中文本显示。
- 轨迹 fixture `fixtures/trajectory-complete.json` 保留 chunk，作为旧格式的回归样例；`streaming` / `streaming-long` fixture 改成「日志快照 + 实时输出」逐帧回放。

## 9. 验收

按[堆采样说明](../../tools/heap-monitor/README.md)在相同工作区和输入下复测。第 1 节的数字来自服务拆分前。开发版记录器可连接主进程、渲染进程和本机服务进程。检验模型解析、Loop 或 Journal 开销时，先确认本轮有 `service-*.heapprofile` 和对应的采样区间。

- 分进程报告累计分配、JS 堆峰值、结束后常驻和总内存峰值。不同进程的数字不能直接当作同一指标的前后对照。
- 功能逐项确认：
  - 实时出字；
  - 渲染进程重载后正在输出的文字补回且不重复；
  - 子 Agent 面板显示子会话进行中文字；
  - 轨迹流式层逐帧更新；
  - TTFT / TPS 与改动前口径一致；
  - 旧会话（含 chunk）正常显示与计时；
  - 远程会话重新观察。

## 10. 排除的方案

- **在消息里嵌入完整流记录**：没有消费方需要，消息体积翻倍。
- **新增 `assistant/attempt`**：失败与中断已有带 `finishReason` 的消息。
- **定期落盘进行中文本**：等于按时间重新引入持久事件，只为崩溃这个低频场景。
- **迁移旧会话文件**：要改写用户数据并重排 seq，风险大，读取兼容已足够。
- **保留 chunk、只在投影或 IPC 层过滤**：日志写入、校验、持久化仍按 token 放大，属于治标。
