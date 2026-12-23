# Context 面板与模型能力事实规范

本页说明输入框选择、会话记录和实际模型之间的关系。连接与五类用途由[模型管理](agent-multi-provider-llm.md)维护，面板的数字、颜色、分段、未知值和历史展示见[Context 面板](../frontend/front-Context面板规范.md)，计量口径见[用量与上下文](agent-token-usage-and-context-state.md)。

## 选择怎样生效

| 环节 | 行为 | 事实入口 |
|---|---|---|
| 输入框 | 本机普通会话优先采用本次手选，再找候选中仍存在的会话选择，然后看受控选择和默认项。思考和速度按当前模型保存草稿 | [输入框状态](../../../apps/desktop/src/renderer/components/composer/use-composer-model.ts) |
| 页面默认 | 已配置时先按键和历史别名解析，找不到可保留配置值。未配置时优先旧默认候选，再取首个可用项，均无时保留旧默认 ID。这一步只影响展示 | [候选解析](../../../apps/desktop/src/renderer/model-selection.ts) |
| 配置会话 | 仅打开、刷新或远端刚就绪不会下发模型。现有会话中改模型、速度或思考会触发 `configure`。只改技能不需要携带模型。新会话发送时可带选择 | [输入框状态](../../../apps/desktop/src/renderer/components/composer/use-composer-model.ts) |
| 服务持久化 | 服务校验选择，有变化就追加并刷盘 `session/model-set`。传 `model: null` 清空选择。输入框操作不回写全局默认值 | [会话配置](../../../packages/core/runtime/src/harness/managed-runs.ts) |
| 准备任务 | 有模型的任务配置（含恢复的选择）优先，其次会话选择，再看所属 Agent 的模型。解析该选择，缺失或恢复时不可用可回退服务默认项。显式选择无效或没有可用默认项会报错 | [模型校验](../../../packages/core/runtime/src/harness/model-selection.ts) |

首次发送、切换会话、重新打开、分叉继承和恢复任务要分别验证。界面显示的模型可能和已经发出的请求不同。改默认 Agent、删除模型或连接也会影响默认项，见[设置与移除规则](agent-multi-provider-llm.md)。外部引擎和远端目标应按各自的候选和能力检查。

## 请求和容量

- [主循环](../../../packages/core/agent-loop/src/loop.ts)把本次模型、路由、尝试序号和容量等写入 `request/header`。`request/context` 的[快照](../../../packages/context/context-engine/src/request-snapshot.ts)保留 `contextModel` 和准备元数据。模型和工具变化的完整记录规则见[请求记录](../agent-plugin-runtime/agent-spec-request-record.md)。
- 刷新目录或改设置不修改旧请求。历史估算按 Journal 折叠，已完成请求的实际用量单独计量。API Key 不进入模型快照、Journal 或投影。
- [估算折叠](../../../packages/util/shared/src/context-estimate.ts)在新请求容量无效时可能沿用上一次有效窗口。一直没有有效值时，快照里的 `0` 只是未知占位。当前 `model.contextWindow` 则可为 `null`。切换到容量未知的模型时需要对照弹层、右侧概览和真实请求字段，避免把沿用值标为新模型能力。
- 弹层宽度跟随输入框。分类和圆环使用上下文估算，不能以服务商返回的输入、输出两项代替。显示格式统一按[面板规则](../frontend/front-Context面板规范.md)，未知上限不能展示成零容量或零占用。

## 验收

1. 区分改输入框、改用途默认项和改默认 Agent。检查重开、显式清空、移除和切换模型时的界面候选、会话记录和实际请求。
2. 选两种已知容量，另加一条没有窗口记录的历史会话和一次从已知切到未知的请求。对照弹层与面板的上限、比例、小于 1% 和缺值表示。
3. 仅凭 Journal 验证可折叠的分类、估算和请求历史。在线实例另验非会话条目的预览与分段读取。检查离线和版本过期的降级。
4. 浅色和深色主题下核查分类颜色、边框和文字。两处复用 `--act-context-*`，不另建 Context 状态文件。
