---
description: "操控电脑，按单个窗口授权，默认在后台操作，只在支持的本机桌面环境启用。"
kind: "package-group"
---

# computer-use

「操控电脑」默认关闭。用户在「扩展 › 插件」开启并重启后，可以从本机 Desktop 的主 Agent 输入框选窗。需要 macOS 15.2 及以上和支持图片与工具的模型。

用户通过系统选择器授权共享一个窗口。发送鼠标和键盘事件另需「辅助功能」权限。取消选窗或拒绝授权时不会开始控制。截图作为会话附件保存在本机，模型服务会收到参与本次推理的图片。按 ⌃⌥Esc 可独立停止控制，历史截图仍可在本会话回看。

## 选择操控方式

- **后台操控**是每次授权的默认选项。保持目标窗口打开且未最小化，你可以在其他应用中工作，即使其他窗口挡住目标也无需切回。切到目标应用或出现无法排除的同进程窗口时会暂停。移开弹窗、切到其他应用后点「恢复」，Agent 须先重新观察。
- **前台操控**需要在授权框内明确选择。将目标窗口置前并保持无遮挡，操作期间会占用系统鼠标和键盘。更换窗口或模式须先停止并重新授权。
- 后台事件带有窗口号，按进程投递。应用可能忽略事件或自行改变焦点，Agent 要看新截图确认结果，不会自动改用前台输入。观察只使用所选窗口的图片，不读取辅助功能树、DOM 或剪贴板。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `computer-use` | 接口 | 库 | — | 平台无关的授权生命周期、动作校验、一次性输入帧、坐标映射和可控的假 Provider |
| `computer-use-macos` | 实现 | 库 | — | 用 ScreenCaptureKit 选窗和截图，CoreGraphics 投递输入，独立进程持锁和清理 |
| `tool-computer-use` | 工具 | 会话 | 关 | 注册 `computer_use`，调用 Host 端口，生成截图引用和历史回看结果 |

## 包之间怎么连

- Host 在已启用的本机 Desktop 服务中提供 `actspace.host.tools.computer-use`，只有用户选窗时才启动原生进程。Host 根据已认证的连接和新受理的主任务核验当前请求、模型和工具开关。断开连接、取消运行或卸载会释放控制，重启后须重新选窗。
- [会话插件](tool-computer-use/README.md) 只依赖平台无关的端口。每次输入都需要最近一次实时观察的帧标识。回看不授予输入权限。Session Journal 增量索引截图，Context Engine 给模型选择有限帧，实际读取按原始工具调用和文件摘要复核。
- [macOS 实现](computer-use-macos/README.md) 由 `scripts/build-computer-use.mjs` 构建。桌面服务启动入口仅在本机启用后为 Host 注入原生 Provider，原生包不进入可复制插件的共享模块名单。开发版从 `dist/computer-use/ActSpaceComputerUse` 加载，发布版从 `Contents/Resources/app/computer-use/ActSpaceComputerUse` 加载。其他平台不编译 Swift。

## 操作光标

「扩展 › 插件 › 操控电脑」中的「显示操作光标」默认打开，下一次选窗生效。它只反馈已投递的指针动作，暂停或停止时清空。后台目标受到遮挡或无法确认可见性时，光标不会覆盖上方的窗口。动效与关闭时的行为见[原生光标说明](computer-use-macos/native/Cursor.md)。

## 入口与测试

`computer-use/src/types.ts` 是端口契约，`controller.ts` 管理授权，`@actspace/computer-use/testing` 提供隔离测试入口。执行 `pnpm build:deps` 后，用 `pnpm --filter './packages/computer-use/*' test` 验证三个包。原生测试及系统条件见 macOS 实现说明。跨层数据流和使用限制见[设计文档](../../docs/design-docs/tool-system/agent-computer-use.md)。
