# Provider wire payload 与 Session Artifact 的分层

同一张图从草稿到历史重载会经历三种表示。交互测试见[桌面附件预览](../2026-08/electron-image-attachments-have-three-identities.md)，独立视觉调用的边界见[图片检查](../2026-08/tool-mediated-multimodal-context-boundaries.md)。

## 三层表示

1. **会话制品**。发送前先把文件上传到目标服务，按会话与提交绑定。Journal 使用制品引用及相关元数据，受托管的正文另存。分叉时哪些能复制，见[分叉与资源归属](../2026-07/session-fork-is-a-structured-snapshot.md)。
2. **供应商输入**。请求边界按模型与适配器选格式。能接收图片时可以转换为内联数据，支持 DeepSeek 文件上传的路径也可发送 `file_id`。纯文本模型可能只得到提示。文件已上传到 Host 不代表已经发给模型。
3. **界面预览**。草稿阶段使用本地有界预览。已发送的图片按所在服务、会话和制品读取。预览 URL 的有效期与会话记录分开，不能把缩略图回写成制品或模型输入。

## 为什么不能只保留一种格式

如果把 base64 直接塞进消息持久化，会放大 Journal、泄露敏感内容，并让 provider 协议细节侵入恢复逻辑。反过来，如果只保存远端 `file_id`，过期或换凭据后本地消息就无法恢复。因此远端 ID 只能是带过期时间的进程内缓存；缓存失效时从本地 artifact 重新上传。

## 可复用的实现清单

- 让 adapter 在 wire boundary 选择 provider strategy，不改 AgentLoop 的 artifact 抽象。
- 缓存键至少包含 endpoint、凭据作用域、session、artifact 和内容版本；不要跨凭据复用远端 ID。
- 对上传设置有限重试，并把 HTTP/网络错误保留为可解释 provider failure。
- 预览 IPC 重新校验 session ownership、MIME、大小和格式；renderer 不直接读盘。
- 为每一种 wire strategy 写请求体 fixture，同时保留“其他 provider 不变”的回归测试。

本条学习来自 [20260913 工具进度、文件产物、模型目录与图片链路修复](../../histories/2026-09/20260913-1612-tool-artifact-provider-image-ux.md)。
