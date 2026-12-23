# 模型事实与控制项：发现目录、能力、费用快照、请求事实

合并自四篇：模型发现/能力事实/费用快照、Request 模型事实与设置状态边界、Provider 能力驱动运行时控制项、Provider 协议迁移三层收口。主线：**“能发现”≠“能力齐全”；设置是可变的，一次请求用了什么是不可变事实；UI 提供体验，运行时守住事实**。

## 1. 三个生命周期

`GET /models` 返回新 ID 只证明该连接看到了模型，不必含图片支持、工具能力、上下文容量、价格。把“能发现”当“能力齐全”会让 UI 接受图片却在发送时失败，也错估费用。

1. **发现目录**随服务商刷新，缓存用于网络失败时继续浏览；按服务商隔离，不能把一个连接的结果放到另一个连接下。
2. **能力与价格事实**来自官方资料或可信元数据；只有已知 ID 才补齐，未知保持未知；别名归一到一个正式身份，避免同一模型多个条目。
3. **请求费用快照**在实际调用时冻结模型、单价、倍率、来源；账单读快照，后续降价不让上周费用自动变化。

模型发布后更换价目是一条版本边界；每天峰谷价是另一种计价策略——产品采用固定高峰估算时，更新版本价目不意味着自动实现时段计费。迁移冲突：旧 Pro 与旧 Flash 同时映射到新 Flash，依赖对象遍历顺序会随机保留配置；必须明确优先级（正式 Flash > 旧 Flash > 退休 Pro）并在测试里反转输入顺序验证；历史请求不参与配置迁移。自检：远端未给价格时能否诚实展示未知？刷新后历史账单会变吗？两个别名同时存在时保留哪份凭据与启用状态？

## 2. 请求事实 vs 设置状态

模型配置可以修改，请求用的容量取当次准备结果。[主循环](../../../packages/core/agent-loop/src/loop.ts)写 `request/header` 的 `contextWindow` 和 `request/context` 的 `data.snapshot.prepared`。同一步重试沿用第一次准备的模型绑定，每次尝试重新记录，消息和工具可以变化。

- `service-settings.json` 保存服务端模型配置和任务绑定。Session Journal 保存当次请求的模型事实和上下文记录，系统提示与工具定义按变化记录。详见[请求记录](../../design-docs/agent-plugin-runtime/agent-spec-request-record.md)。
- 陷阱：renderer 直接读当前选中模型，会把历史请求映射到新模型；为兼容旧数据写死 200K，把“未知”伪装成“确定”；只记录 provider usage 两桶，丢失 system prompt、rules、skills、tool definitions 等上下文组成。

## 3. 运行时控制项是 capability 管线的末端

同一“推理模型”标签下，供应商支持的控制方式可以完全不同（只能开关；有限 effort 档位；强制推理；目录没声明任何可调参数）。UI 写死 Thinking/Low/Medium/High，结果是“控件能点，请求无效或被拒”。

```text
provider catalog -> metadata normalization -> model capabilities -> usable model view
-> UI control -> IPC input -> runtime validation -> provider request adapter
```

- 供应商事实经[模型层](../../../packages/util/shared/src/model-layers.ts)归一化。转换旧能力时，不支持推理则没有档位，支持推理却没有有效强度时用 `high`。只有允许关闭且没有强制推理时才加入 `off`。
- UI 按有效能力给选项，运行时核对最终模型，适配器翻译成供应商参数。未选择覆盖值时要跟踪实际默认值，不能推断网络请求一定省略 effort。
- 排查模型能力变化时，依次查目录是否发布、Host 路由是否重新准备并切换、客户端是否收到 `models` 通知并重新取数。已安装模型按字段合并用户覆盖、服务商事实和精确目录结果。历史请求保留当次事实，不能用刷新后的值倒填。
- 还要分别确认上下文容量和单次输出上限、IPC 到 Loop 的传参、供应商字段的归一化，以及切换模型时思考选项是否串用。

## 4. 协议迁移要同时收口三层（DeepSeek OpenAI-compatible thinking effort）

迁移协议时，一起核对模型元数据、发出的请求和旧设置中的 URL。只调整明确匹配的旧官方地址，避免影响自定义代理。

- 历史的 High/Max 两档和默认 Max 已变更。[内置 DeepSeek Flash](../../../packages/util/shared/src/model-config.ts)的推理强度是 `low / high / max`，默认 `high`。
- [请求参数转换](../../../packages/llm/llm-pi-ai/src/reasoning-options.ts)中，推理和强度都未指定时不补字段。DeepSeek 在 OpenAI Completions 路径显式开启推理、未指定强度时使用 `high`。其他供应商按各自协议处理。
- 自检：非 Composer 入口是否也得到正确默认 effort？旧设置会让新协议请求继续发往旧 endpoint 吗？是否意外改变其他 provider 的 Auto/默认推理策略？

来源：`docs/histories/2026-09/20260902-0015-context-model-facts-and-popup.md`、`docs/histories/2026-07/20260725-2010-model-search-reasoning-effort.md`、`docs/histories/2026-07/20260731-1319-deepseek-openai-thinking-effort.md`。
