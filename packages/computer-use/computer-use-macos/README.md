# @actspace/computer-use-macos

本包实现 [Computer Use Provider](../computer-use/src/types.ts)。Host 调用 `createMacOSComputerUseProvider({ helperPath, visualCursor })`，其中 `helperPath` 为随包可执行文件的绝对路径。可选回调 `visualCursor` 在每次绑定时读取光标偏好，省略时默认开启。检查权限、请求单项权限、查找目标及控制窗口按需启动同一可执行文件。模型只能提出应用名称或 Bundle ID，不能指定窗口号、进程号、授权标识或原生路径。

## 系统条件和用户控制

- 仅此功能要求 macOS 15.2 或更高版本。系统选择器自 macOS 14 提供，[SCContentFilter.includedWindows](https://developer.apple.com/documentation/screencapturekit/sccontentfilter/includedwindows) 从 15.2 起才可校验返回的窗口身份。旧系统和其他平台返回 `unsupported`，不影响应用其余功能。
- 两种绑定方式都要先有「辅助功能」和「屏幕与系统音频录制」权限。`permissions()` 用 [CGPreflightPostEventAccess](https://developer.apple.com/documentation/coregraphics/cgpreflightposteventaccess()) 与 [CGPreflightScreenCaptureAccess](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess()) 检查本进程能否投递事件和捕获画面。它不申请权限，不占用控制锁。仅用户明确点击申请时传入 `accessibility` 或 `screenRecording`，调用对应的 `CGRequest…Access` 并重查两项。若仍未获准，尝试打开对应的系统设置页面。若跳转失败，从「系统设置 › 隐私与安全性」进入上述对应项目，按 macOS 显示的应用名称允许，必要时按系统提示重新启动，再检查状态。
- **Control + Option + Esc** 全局急停由 helper 的 Carbon 事件处理器直接接收。注册失败拒绝选窗。用户还可在 ActSpace 暂停或停止。停止后本轮不能重新取得操控权。应用授权可在新任务复用，手动选窗只对当前绑定有效。
- 每次选窗默认后台。保留目标窗口，最小化同一应用的其他窗口，并切到别的应用工作。其他应用可覆盖目标。只有明确选择「前台操控」才需把目标完整置于一台显示器上并保持在最前，首次观察和主动恢复时最多等 15 秒。
- 暂停后检查原因，排除干扰再点「恢复」。让 Agent 重新观察、左键单击目标输入框并核对新截图，再输入文字或按键。若应用不响应，先检查实际画面。切换方式须先停止并重新授权。

## 应用审批与绑定

1. `resolveApplication` 按已运行普通应用的本地化名称或 Bundle ID 完整匹配，忽略大小写，排除 ActSpace 自身。无可见窗口时返回带 `needsOpen` 的候选。没有运行中的匹配时，在常用 Applications 目录按应用文件名或通过系统按 Bundle ID 查询唯一已签名的 .app。没有唯一安装目标时返回 `application_not_found`。本机确认后 `openApplication` 重新核实身份，以不请求激活的配置打开一次并有限次检查窗口。若应用仍自行置前，用户须返回桌面端确认。仍无可见窗口时返回 `window_unavailable`，由用户手动恢复。查找不占控制锁，不截图。只返回目标应用名称、其屏幕上可共享的普通窗口标题和 Host 内部标识。名称和标题分别最多 128、256 个 UTF-16 码元，移除控制字符。标题只用于本机选择。超过 32 个候选窗口时拒绝，避免把不完整的列表当作全部窗口。
2. [签名校验](native/Sources/ActSpaceComputerUse/ApplicationIdentity.swift) 通过 Security 框架校验运行中进程的 [Apple 签名锚点](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)、签名标识、签名团队和可执行文件真实路径。Apple 自有签名可无团队号。身份摘要由签名标识、签发方和真实路径共同生成，更新时只要这三者不变即可沿用应用授权。运行进程与磁盘代码不一致时返回 `application_changed`。未签名、临时签名或无法核实身份时返回 `unsupported`。窗口标识另外绑定应用身份、进程号、内核记录的启动时间和窗口号，应用重新启动后旧窗口标识失效。
3. Host 取得授权并确定单个窗口后调用 `select({ target, mode: "background", … })`。原生 `bind` 指令在持锁和注册急停后复查系统权限、身份、进程代次与当前窗口，构造 [单窗口过滤器](https://developer.apple.com/documentation/screencapturekit/sccontentfilter/init(desktopindependentwindow:))。过滤器内容或回执与指定目标不符时拒绝，不启动系统选择器，不改用前台。直接绑定的状态标题只显示核实过的应用名称。运行中每秒、截图前后和输入各步都重查权限，撤销后结束控制，并尝试沿原路径释放已按下的键或鼠标。
4. 只有用户主动发起、不含 `target` 的 `select` 才打开 macOS 单窗选择器。该路径允许用户明确指定前台，授权仅限本次。取消或选择不明确时没有可操作帧。

## 观察与投递

- Host 将选窗模式绑定到当前授权。`select` 和 `bind` 的请求与成功回执必须携带一致的 `mode`，旧版 helper 未确认模式时关闭连接。后续截图与输入不携带模式。后台首帧及恢复时 `waitForForegroundMs` 为 0，无需交接。只有前台可等待交接。
- 每次授权对应独立进程、随机标识、系统返回的同一单窗过滤器、窗口号和所属应用实例。收到选窗更新时撤销原授权。每次观察调用一次 `SCScreenshotManager`，去除阴影和光标，禁用子窗，保留完整窗口。按实际图片尺寸返回 PNG，最长边 4096 像素、最多 5 MiB。超出字节预算只等比例缩小同一幅图。
- 上层按图片像素中心缩放一次，本包接收全局逻辑点，滚动正值向右、向下。拖动前预检完整路径，每步再次校验。文字通过 Unicode 事件输入，只允许约定的编辑键与组合键。不读辅助功能树或 DOM，不使用剪贴板。
- 后台由 [WindowEvent](native/Sources/ActSpaceComputerUse/WindowEvent.swift) 构造带窗口号的鼠标、滚动和键盘事件，指针位置换算到窗口内，复核事件窗口号及局部坐标后经 `postToPid` 投递给目标进程。不移动系统指针，不激活窗口，不走全局鼠标通路。按下事件不借用硬件事件序号。根据距离将拖动分成 30 至 150 步，文字每个 Unicode 标量单独投递，保留完整代理对。前台鼠标使用系统事件通路，键盘发往前台目标进程。
- 工作区激活和失活通知、每秒一次的窗口检查及每步复核用于暂停或撤销。每步工作量与当前屏幕窗口数相关，不访问会话历史。系统检查与投递之间存在竞态，应用可能忽略事件、转移焦点或弹出新窗口。已发事件不能撤回，结果未知时返回 `unknown`。收到 `sent` 或 `unknown` 均禁止自动重放，必须查看新截图确认。
- 每个进程一次只允许一个请求。标准输入每行不超过 16 KiB，返回每行不超过 8 MiB。用户申请权限和手动选窗限时 120 秒，查询、解析、直接绑定各 15 秒。输入限时 10 秒，后台逐字输入按 UTF-16 长度每个码元另留 10 ms，总时限不超过 30 秒。截图另有 15 秒处理时间。取消不等待操作队列，普通暂停保留选窗资格。关闭或断连触发 EOF 清理，超时后强制结束失去响应的 helper。stderr 丢弃，错误只传固定代码。
- 同一可执行文件的独立监护进程在系统用户临时目录取得 `flock`，与 `ACTSPACE_HOME`、`HOME`、`TMPDIR` 无关。按下前只记录释放事件及其投递目标，正常松开后清除。主 helper 崩溃时监护进程从管道 EOF 恢复最后待释放事件，然后退出。后台释放沿用原窗口与进程。若查不到原窗口归属，主进程报告结果未知并断开，监护进程再独立核对一次。仍无法确认时放弃释放，绝不改发全局事件。监护进程在退出前最多保留 150 ms，降低最后的松开事件因进程过早退出而丢失的概率。锁文件保留原 inode，持锁描述符关闭即解除互斥。若监护和主进程同时被强制终止，系统无法保证执行清理。

## 遮挡与键盘焦点

### 后台

- 目标应用已激活或成为前台进程时，以 `target_in_use` 暂停。窗口必须仍在当前屏幕的窗口列表中，进程、窗口号和几何与授权和观察一致。其他应用的遮挡不影响投递，因而不用系统鼠标命中判断后台目标。
- 最小化、前台进程不明、检测到其他同进程窗口（含透明窗口）等无法隔离的情形以 `background_unavailable` 暂停。仅允许例外处理选窗期间确认的系统共享控件，要求同一窗口号并符合下述标题栏位置和尺寸。判断控件时核对其在选窗前不存在、选窗后紧邻目标上层。任何落入该控件的后台鼠标点均拒绝。
- 文字和按键还需 Agent 在 180 秒内向当前窗口顶部 32 逻辑点以下的内容区左键单击一次，且重新观察后几何未变。证据不足时同样暂停。其他指针操作、暂停、切换空间或失败会清除记录。用户在其他应用中的键鼠活动不会代替这次单击，也不会清除记录。上一次单击并不能证明应用已把光标放进正确的编辑器。目标有歧义时请停止输入。

部分应用会忽略首击、悬停、拖动、快捷键或某些字符。AppKit 视图是否接收非活动窗口的首击受 [acceptsFirstMouse(for:)](https://developer.apple.com/documentation/appkit/nsview/acceptsfirstmouse%28for%3A%29) 影响。不能以额外点击、激活应用、全局事件或修改剪贴板补救。需要前台操作时由用户停止并重新选择。

以下记录来自 macOS 26.3 上的合成测试窗口，两个应用均未激活，测试窗口被另一个应用遮挡。窗口标识固定到测试进程。更换应用、页面或系统版本后，仍需检查实际效果。

| 测试窗口 | 观察到的变化 | 需要留意 |
|---|---|---|
| AppKit | 标准按钮触发。两个原生输入框可分别输入中英文，方向键、退格和删除有效。自绘画板可拖放和分区滚动 | 默认自绘区单击没有命中。全选、撤销、重做未生效，增加标准菜单后仍未观察到预期变化 |
| Electron 45 的本地网页 | 按钮计数变化，滑块到指定比例，输入框显示完整中英文，列表滚到末项 | 悬停提示未出现 |
| WKWebView 的同一测试页 | 滚动后列表到达末项，先前拖动的滑块此时才显示 74% | 拖动后立即截图和等待均仍为 20%。按钮计数、悬停提示和输入内容未变化。独立浏览器仍须另验 |

### 前台

- 普通窗口置前会暂停。鼠标使用 [NSWindow.windowNumber](https://developer.apple.com/documentation/appkit/nswindow/windownumber%28at%3Abelowwindowwithwindownumber%3A%29) 检查命中。其他进程的浮层与目标相交时，检查交集中心和四个向内缩进的点。五处都实际命中目标才视为鼠标穿透。采样可能漏掉局部遮挡，所有投递点仍须单独命中目标。仅可直接排除本进程当前[光标面板](native/Cursor.md)的确切窗口号。若命中它，核对进程后再检查它下方的第一层。
- 部分 macOS 版本会在共享窗口上方增加同进程的[标题栏控件](https://github.com/callstack/agent-device/issues/3961)。仅当它紧邻目标上层、位于普通窗口层、距左上各 6 逻辑点且大小为 66 × 20，中心命中控件、下一层命中目标、右边与下边及主窗中心均命中目标时，才允许继续观察和操作主窗其他区域。命中控件本身的点击或拖动点一律拒绝。
- 文字和按键要求屏幕窗口列表中没有同进程的其他候选窗，即使它的透明度为零。上述控件只有满足额外条件才能例外。选窗前仅暂存可见窗口号集合，目标必须已在其中，控件必须是选窗回调时或约 1 秒后一次补查时新出现的窗口号。此后仅认这一个控件。helper 还须在 180 秒内向目标顶部 32 逻辑点以下的区域发过左键单击，原点击点仍命中主窗，几何不变，且未出现新的硬件按键、鼠标按下或修饰键变化。只比较硬件事件计数，不读取按键内容。其他指针动作、暂停、恢复、切换空间和异常均会清除上次单击记录。
- 这些约束依据公开窗口元数据和命中结果推断焦点，无法直接确认另一应用内部的键盘接收窗口。控件形态变化或来源不明时可能拒绝输入。应用主动转移焦点或在检查与投递之间改变窗口仍有风险。

## 构建和定向测试

使用 Swift 6 工具链及 macOS 15.2 或更高版本的 SDK。只在 macOS 构建原生程序。开发和打包都应解析本轮构建的 `ActSpaceComputerUse` 可执行文件，保留执行权限并放到可直接启动的位置。以下命令从仓库根目录执行。

```sh
native=packages/computer-use/computer-use-macos/native
swift build --package-path "$native" -c release
swift build --package-path "$native" -c release --show-bin-path
pnpm --filter @actspace/computer-use-macos typecheck
pnpm --filter @actspace/computer-use-macos test
```

改动光标绘制后，还可运行 `swift build --package-path "$native" -c release --arch x86_64` 验证 Intel 目标。屏幕坐标使用 `CGFloat`，从时间算出的比例在参与坐标运算前转换，避免不同工具链选择不同的数学函数重载。

安装完整 Xcode 时运行 `swift test --package-path "$native"`。仅安装 Command Line Tools 且 SwiftPM 找不到 Testing 时，显式传入框架和运行库目录。

```sh
native=packages/computer-use/computer-use-macos/native
dev="$(xcode-select -p)/Library/Developer"
swift test --package-path "$native" --enable-swift-testing --disable-xctest \
  -Xswiftc "-F$dev/Frameworks" -Xlinker "-F$dev/Frameworks" \
  -Xlinker -rpath -Xlinker "$dev/Frameworks" \
  -Xlinker -rpath -Xlinker "$dev/usr/lib"
```

核对末尾实际收集的 Swift Testing 用例数。只有 `Build complete` 无法证明测试执行。原生测试拦截投递、生成合成图片，使用独立的 Apple 签名进程验证身份，并用真实监护进程验证跨目录互斥、持锁期间被动查询、EOF 和异常退出。TypeScript 测试使用模拟 stdio 和真实控制器。这些检查不请求系统权限、不操作真实窗口。系统提示、绑定、选窗、急停快捷键和实际投递须在独立无敏感内容的窗口上另行验证。
