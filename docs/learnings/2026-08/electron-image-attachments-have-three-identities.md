# Electron 输入框的图片粘贴、预览与发送

## 问题本质

输入框需要尽快显示用户选中的图片。预览能打开只说明当前界面拿到了可解码的内容。发送到另一台服务、重新打开历史或换模型时，依赖的资源各不相同。三种表示及其转换见[图片、制品和供应商请求](../2026-09/20260913-provider-artifact-wire-boundaries.md)。

## 为什么粘贴要单独验证

文件选择和拖放通常有原始文件，粘贴截图可能只有内存中的字节。

1. 桌面 [IPC](../../../apps/desktop/src/main/ipc/native.ts) 把 `desktopRoot` 交给[导入服务](../../../apps/desktop/src/main/composer-attachment-service.ts)。主进程检查长度、签名和可解码性，写入 `<userData>/artifacts/composer-attachments/`，返回本地路径和预览。
2. 草稿可以显示有界的 `data:` 缩略图，拖放也可用临时 `blob:`。移除附件只移除本次选择，不能顺带删除用户原文件。
3. 发送时把文件上传到目标 Host。历史缩略图靠对应会话的制品恢复，测试时要覆盖原始文件不再可用的情况。选择入口、限额和失败处理见[输入框规范](../../design-docs/frontend/front-聊天输入框规范.md)。

## 常见陷阱

- **测试只断言缩略图容器存在**：CSS 占位仍会让测试通过，必须断言实际 preview URL 或在 Electron 中看真实像素。
- **用模型 capability 控制发送按钮**：有工具委托后，“主模型不原生支持图片”不等于“本轮不能发送图片”。UI 应允许提交，runtime 再按能力分流。
- **previewUrl 进入持久化事件**：data URL 体积大且可能包含敏感像素；在 renderer 到 runtime 的边界剥离，而不是依赖后续日志脱敏补救。
- **发送后只检查当前缩略图**。切换会话或重载后，再核对图片像素、尺寸以及预览能否打开。空占位或残留在内存中的旧图片都会让简单测试误判。
- **移除附件时忘记释放 blob URL**：blob URL 应在移除、发送结束或组件卸载时回收，避免长会话持续占用内存。

## 自检

- renderer 当前拿到的是网页可加载的预览，还是本地文件路径？
- 本地选择、上传的目标 Host、会话制品三者能否对应？粘贴图片是否已读到，还是只有缩略图？
- session 事件中是否意外包含 `data:image/...;base64,...`？
- session 回读是否能在不修改持久化文件的前提下恢复真实缩略图？

关联变更：`docs/histories/2026-08/20260801-2152-fix-composer-image-attachments.md`
