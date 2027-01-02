## [2027-01-02 11:56] | 修复桌面工作台左右顶栏空白无法拖窗

### 执行环境

ActSpace 桌面窗口与布局成员，Codex，macOS Electron。

### 用户诉求

> 窗口好像只有按住中间才能拖动，希望左右两边顶部的空白也能拖。

### 改动与原因

桌面工作台只在 `.chrome-center` 上声明了 `drag`，紧凑右栏打开时还会关掉中间拖窗区。现在 44px 顶栏的三列共用 `drag`。顶栏继续让指针穿透，标题、按钮、操作组恢复命中，交互控件和 14px 分栏手柄用 `no-drag` 排除。右侧按钮之间及外侧的留白也可以用来拖窗。同步工作台布局规范。

### 验证

- 新增 Chromium 回归在旧版读到左、中、右、右侧操作区依次为 `none`、`drag`、`none`、`no-drag`。修复后 `test:space-panel-tab-layout` 通过，覆盖三栏、侧栏收起、480px 覆盖面板和普通会话。
- 使用临时主目录、桌面数据和工作区启动真实 Electron 和本地服务。在 1400px 宽的 Space，AppKit `hitTest` 验证三栏空白均命中原生标题栏，系统窗口按钮仍命中原生控件，标签、菜单、调宽手柄与顶栏下方内容命中网页。收起侧栏和切换到 480px 右侧覆盖面板后复核通过。实际操作了面板标签切换、拖动排序、菜单开关、折叠和两条分隔条调宽。
- 桌面类型检查、主进程和 preload 构建、桌面测试、前端 token 和主题、renderer bridge、当前文档检查及 lint 通过。

### 横向溢出补验

- 独立验收发现，横向滚动时，Electron 仍用被裁掉的标签原始矩形排除拖窗。新增回归在第一版修复上失败。右栏与 Space 成员标签溢出时改为仅登记可见滚动区，内部间隙保留给滚动，子元素用 `initial` 清除独立矩形。
- 完整隔离 Electron 保持默认六标签并选中「成员」。1440px 窗口拖动右栏从 390px 到 320px，滚动偏移 0 → 84 → 0 时 `(1404,22)` 均命中标题栏。480px 窗口偏移 0 → 82 → 0 时 `(110,22)`、`(165,22)`、`(444,22)` 均命中标题栏。两端可见标签仍命中网页，点击切换、窄窗排序、调宽和恢复到 820px 的检查通过。

- 中栏打开两个成员标签，收起右面板并缩到 480px。在 70px 宽的滚动区从 0 滚到 174.5 再回到 0，`y=22` 上 `x=352、355、378、382、389、438、441、445` 均命中标题栏。通过「全部标签」切换成员后返回协调 Agent，恢复宽窗并关闭两个成员标签，输入草稿仍在。

### 跨平台测试

Linux CI 在 480px 场景等不到「所有标签页」。浏览器对照确认，不预留 macOS 窗口按钮时标签可用宽度为 309px，六个标签能放下。启用主程序已有的 `mac-window-controls` 后，可用宽度变为 239px，按 Linux 字宽实测的 259px 标签组触发真实溢出。只在该窄窗测试中指定窗口按钮布局，不改变产品代码、溢出判断、断言或超时。

### 未验证与遗留

macOS 未授予系统鼠标事件投递权限。窗口内合成手势没能移动原来可拖的中栏，无法据此验证三栏实际拖窗位移。需用物理鼠标或触控板从三栏顶部空白分别按下并移动，核对窗口跟随。未在 Windows、Linux 上实测。

### 关键文件

- `apps/desktop/src/renderer/styles/electron.css`
- `apps/desktop/src/renderer/components/WindowChromeBar.tsx`
- `apps/desktop/src/renderer/components/SplitView.tsx`
- `apps/desktop/src/renderer/components/right-panel/RightPanelTabStrip.tsx`
- `apps/desktop/src/renderer/components/space/tabs/SpaceTabBar.tsx`
- `apps/desktop/scripts/test-space-panel-tab-layout.mjs`
- `docs/design-docs/frontend/front-工作台布局与面板交互规范.md`
