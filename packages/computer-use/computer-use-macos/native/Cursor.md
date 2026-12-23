# Agent 操作光标

在桌面插件设置中开启后，下次选窗生效。helper 读取 `select.visualCursor`，缺省为开启。关闭时不建立光标、面板或刷新回调。

## 从投递到绘制

- `DispatchInput` 完成校验并实际投递后才通知光标。只有带位置的鼠标步骤进入绘制。文字和按键不会传入。正常单击和拖动终点在松开后通知，拖动期间沿用真实按下状态和逐步投递的位置。反馈代表系统事件已发出，目标是否响应仍要看下一张截图。
- `CursorMotion` 直接使用输入的全局逻辑点。窗口左下角的 AppKit 原点由主屏高度和目标矩形换算。图层内的尖端坐标为 `(point.x - rect.minX, rect.maxY - point.y)`。仅图层清晰度使用窗口的 backing scale，避免对 Retina 或已缩小的图片再次转换。
- `CursorOverlay` 延至首次已发鼠标事件才异步创建透明、不可激活、鼠标穿透的独立面板。只在面板可见时提供其原生窗口号，窗口守卫按本进程和该窗口号核验。挂载光标图层前，面板内容视图显式开启 `clipsToBounds`，避免 AppKit 重置根图层的 `masksToBounds`，使箭头、阴影与波纹都裁切在目标窗口矩形内。原有单窗截图继续用系统选定的单窗过滤器，排除子窗口和系统鼠标。光标不写入截图或工具结果。
- 后台每次输入复用窗口检查的快照，展示前和排序后复核目标窗口号、进程、几何和层级。面板使用普通窗口层级，紧邻目标上方，不置顶、不移到新空间。先以透明图层排序并提交，等系统窗口列表能确认面板的位置后才绘制。面板未登记、错位或被其他应用遮住一角都会隐藏反馈。动画期间约每 50 ms 复核一次，发现遮挡时清除轨迹。前台沿用浮动面板。
- 系统共享控件必须在选窗时确认。另有一种 macOS Dock 层在桌面空闲时仍覆盖整块显示器，窗口列表显示其不透明度为 1。只对至多一个位于面板上方、与整块显示器边界完全一致、层级及系统进程标识和可执行文件路径均匹配的 Dock 窗口做额外检查。目标内九个采样点必须都命中目标本身，最多穿过本进程已核实的光标面板。其他相交窗口仍会阻止显示。此判断只影响绘制，不改变投递、授权和截图。无需额外采集图像。
- `CursorCanvas` 用单条闭合路径绘制无柄、尾部内凹的圆角纸飞机。尖端是局部原点，白边和柔和阴影衬出轮廓。原生面板固定使用[桌面紫色调色板](../../../../apps/desktop/src/renderer/styles/tokens.css)的两种颜色。箭头、点击圈和滚动提示使用深紫 `#7849D1`，尾迹从尖端向后过渡到浅紫 `#B394F5` 并消失。无需读取目标应用的主题或采集背景图。
- 点击在目标处缩放并产生波纹，第二次点击投递后才显示第二圈。滚动以方向箭头提示。普通移动使用最长 220 ms 的曲线，拖动直接跟随实际采样点。启用系统「减弱动态效果」时取消滑动和尾迹，保留静态手势提示。
- 每个会话只保留一条当前轨迹，重定向从当时位置开始。显示刷新使用 `CADisplayLink`，每帧最多用 8 段轨迹、2 个波纹。新输入不等待动画。滑动结束后 720 ms 内隐藏，停掉刷新，只记住本次授权的最后落点。窗口创建或定位不成功时放弃绘制，投递结果独立返回。
- 主动暂停发送 `{"id":0,"op":"hideCursor"}`，不参与请求编号和回复，清除已观察的几何、输入资格、单击记录和光标。取消消息负责中断进行中的输入。工作区或屏幕配置变化、取消、失败、停止、急停和断连时清除反馈，恢复须重新观察。
- 后台收到应用激活通知时隐藏面板，激活的是目标应用时另行暂停。前台在目标失活时暂停。观察前后、输入前和每秒一次的窗口复核还会检查身份、几何和对应模式的投递条件。短暂变化仍可能发生在检查间隙。

## 验证

从仓库根目录执行。以下命令适用于仅安装 Command Line Tools 的 macOS。移除 `ACTSPACE_CURSOR_FRAMES` 环境变量可只跑测试。输出为同一图层在浅深合成背景上的 180 张 2× PNG 及 3 秒 GIF。测试只用拦截的输入、虚拟时刻和离屏画布，无需系统授权。

```sh
dev="$(xcode-select -p)/Library/Developer"
dir="$PWD/artifacts/acceptance/computer-use-v1/local/engineering/cursor-native"
mkdir -p "$dir/frames"
ACTSPACE_CURSOR_FRAMES="$dir/frames" swift test \
  --package-path packages/computer-use/computer-use-macos/native \
  --scratch-path "$dir/.scratch" --filter 'InputTests|CursorTests|CursorRenderTests|CaptureTests' \
  --enable-swift-testing --disable-xctest \
  -Xswiftc "-F$dev/Frameworks" -Xlinker "-F$dev/Frameworks" \
  -Xlinker -rpath -Xlinker "$dev/Frameworks" -Xlinker -rpath -Xlinker "$dev/usr/lib"
```

`CursorRenderTests.purplePlaneAndFadingTrailShareTheTip` 核对两翼与尾部内凹、手势配色、轨迹起点和透明度递减。用上面的动图观察纸飞机越过浅色与深色分界时的轮廓。第 18、25、55、100 帧分别可见滑动、点击、滚动和拖动。

`CursorRenderTests.appKitClipsCornerRipplesAfterLayout` 将生产图层挂到离屏 `NSView`，布局后检查裁切和坐标方向。在四角分别绘制点击波纹，核对箭头尖端位置并清空目标矩形，确认 2× 位图外圈没有剩余像素。

真实显示刷新、焦点、命中穿透、授权中断和截图隔离需在用户授权的测试窗口另验。比较同一静态图案在浮层出现前后的单窗 PNG、会话附件和发给模型的图，并核对相邻窗口事件数。后台另测部分和完全遮挡，检查上层窗口无光标覆盖，仍保留焦点并能正常编辑。
