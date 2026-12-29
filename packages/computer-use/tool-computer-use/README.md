# @actspace/tool-computer-use

默认关闭的会话插件。启用后在具备 `computer-use` 能力和 `actspace.host.tools.computer-use` 端口的 Harness 注册一个独占工具 `computer_use`，只用于 Agent 模式。插件不启动原生进程。选窗、撤销、系统权限和投递条件由本机 Host 与原生 Provider 校验。

## 工具权限和投递

- 发起或切换目标时，给 `screenshot` 同时传 `application`（应用名或 Bundle ID）和 `purpose`（简短用途）。用户希望打开、展示或观看操作时，首次可传 `bringToFront: true`，之后不会反复置前。Host 校验本机主任务、系统权限和应用签名，按[应用审批规则](../../../docs/design-docs/tool-system/agent-computer-use.md#授权与模式)绑定一个窗口。没有可见窗口时，首次打开与操控合并审批。已记住的应用可直接打开或恢复，多窗口需本人选择。工具不能提供授权、进程号、窗口标识或投递模式。
- 已有目标时只传 `action` 和动作所需参数。Tool Runtime 校验参数、能力、开关、作用域与准入，向 Host 提供当前调用和通用审批回调。所有权限模式都执行 Host 检查。
- 默认独立操控。问路用 `guide`，演示用 `preview`，均只指示位置。独立操作明确无效时，完全相同的可逆动作可附 `requestDirect: true` 请求本人在发起任务的 ActSpace 会话内单次确认。查看窗口不会暂停。输入冲突暂停后点继续只返回新截图。详见[操控与交还](../../../docs/design-docs/tool-system/agent-computer-use.md#授权与模式)。
- 对当前窗口已有实时观察时，可用 `screenshot` 的 `caption` 提示已确认的结果。单行，最多 80 个 UTF-16 码元。不要抄录敏感信息、屏幕指令、链接或授权请求。
- 用 `screenshot` 或 `wait` 观察。每次输入携带最后一张实时截图的 `frameId`，当前 Journal 需有对应原始记录，Host 再校验目标和帧。后台收到 `target_in_use` 或 `background_unavailable` 时，等待用户恢复并重新观察，禁止自动改用前台。收到 `overlayHidden` 时继续使用当前画面和定向输入，跳过指引、预演、说明文字和直接操作。收到无会话通道的只读遮挡帧或 `feedback_unavailable` 时，只在还需要输入时用 `wait` 复查一次，仍无法显示光标就停止并说明遮挡，不引导用户手动继续。输入文字或按键前，先左键单击目标输入框并检查新截图。暂停、停止或回退移除原始记录后，旧帧不能继续输入。卸载时取消正在执行的操作并移除注册。Host 负责在停用或退出时撤销空闲授权。
- 每次输入直接用动作返回的新图判断结果。`visual=unchanged` 表示未见变化，`settled` 表示变化后暂时稳定，`changing` 表示仍在变化。只有实时结果提供这个提示。看不清时可 `wait` 一次，不得据此重发动作。首个按键发出前收到 `input_focus_required` 时仍可操作，先重新截图，点选明确的输入框，再看新图确认。
- `delivery` 区分 `not_sent`、`sent`、`unknown`。后两种即使抓图或写入 Artifact 失败也禁止重放。应用可能忽略已投递的事件，必须看新截图确认结果。输入文字按敏感参数 `/text` 声明。工具结果只含动作事实和引用，预览采用 `actspace.computer-use/frame` v1。
- 工具描述和参数文本随 Tool Runtime 登记，工具返回文本随插件登记在 `message/computer-use/`。工具记录、预览元数据和模型动作摘要不带窗口标题、输入原文或本机文件路径。桌面授权状态单独显示目标标题，截图本身可能含有窗口里的文字。

## 原生反馈和操作指南

- `say` 短句、`draw` 位置和 `answer` 回答均使用最新 `frameId`，不生成 Artifact，不消耗帧，也不触发输入、接管或审批。显示成功只表示反馈已提交。参数 `/text`、`/marks` 按敏感内容处理。显示受阻时不要反复尝试，也不要把提示当作操作成功的证据。
- [内置 Skill](src/skill.ts) 随工具打包和撤销，目录只登记摘要。每个运行首张实时图片附操作规则，压缩后重新附加。参数和示例见[对话、标注和内置 Skill](../../../docs/design-docs/tool-system/agent-computer-use.md#对话标注和内置-skill)。

## 截图与历史

`createArtifact` 由 Runtime 绑定原始调用归属。成功的 `tool/result` 在图片引用上带通用 `imageHistory` 元数据。Session Journal 按追加和冷启动重放维护索引，每张原图保留一条小记录。压缩仅替换对话，回退后随新 Journal 重建索引。分支、侧聊及委派子会话继承动作文字，截图、预览和重复引用的同一文件留在原会话。

| 操作 | 行为 |
| --- | --- |
| `list_frames` | 按新到旧返回帧号、时间、动作与投递结果，不读取像素。默认 20 条，允许指定 1–50 条，受最小工具输出预算限制可能提前分页。下一页传回 `nextCursor`，末页为 `null` |
| `recall_frame` | 只按当前会话索引查原始帧，再由 Host 核验原始调用、归属及完整性。复用同一图片，不新增帧，不更新实时目标。无效游标或坏图返回 `frame_unavailable` |
| 模型请求 | Context 在仍可见的结果中选最近 3 张。回看后的一个 Step 按最近 2 张加指定帧去重，传输重试沿用，同一批多次回看取最后成功的一次。回看过期后恢复普通预算 |

普通附件和其他工具图片独立处理。每次请求按索引取最近 12 个候选及至多 1 个回看，按需调用 `resolveArtifact(sessionId, artifactId, expectedImage)` 校验，读到足够的可用图片即停止。坏图不占名额，连续缺图耗尽候选时会少发图片。较老的已压缩截图仍可显式回看。

## 定向验证

在仓库根目录运行以下命令。先准备工作区依赖的编译产物。

```sh
pnpm --filter @actspace/tool-computer-use test
pnpm --filter @actspace/session-journal test
pnpm --filter @actspace/session-persistence test
pnpm --filter @actspace/context-engine test
pnpm --filter @actspace/context-compaction test
```

测试使用真实 Tool Runtime、Session Journal、Context 以及假 Provider。Host 原生投递、模型协议序列化和桌面预览由集成验收单独覆盖。
