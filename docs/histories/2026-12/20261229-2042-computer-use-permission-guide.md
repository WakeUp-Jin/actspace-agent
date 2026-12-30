## [2026-12-29 20:42] | 修复操控电脑重复弹出 macOS 授权提示

### 🤖 Execution Context

- Codex，GPT-6，macOS 工作树。隔离应用交互复验由 gpt-6.1-sol 执行。

### 📥 User Query

> 辅助功能和录屏授权只打开对应的系统设置页，保留贴边拖拽引导。授权生效后引导消失，新打开的设置页退到后台，已有窗口和用户切换后的页面保持不动。

### 🛠 Changes Overview

- 原生程序先被动检查。缺权时只从用户发起的请求打开对应设置页。确认授权生效后收起引导，仅从本次新开的同一个前台权限窗口返回原 ActSpace 应用。
- macOS 提供方合并同一项请求。回焦复查可结束对应的旧引导，过期结果不能关闭另一轮引导。后续请求重新检查，不缓存授权结论。
- 补充原生与提供方用例、产物检查和两种隔离窗口的焦点回归。同步设计、使用说明、验收清单和官网更新日志。

### 🧠 Design Intent (Why)

过去先调系统申请接口，尚未立即生效时又跳转到系统设置。两条路径可以同时显示。回到桌面应用触发的新检查也无法结束原生引导进程。现统一由系统设置承接授权，保留拖入当前应用的入口。权限判定始终以实际复查为准。

切换系统设置的页面不会改变窗口编号。回到 ActSpace 前须同时核对发起方、进程、窗口、页面标题和前台状态。窗口隐藏的调用返回值与最终窗口状态可能不同，验收分别观察窗口可见性和实际焦点。

### 验证

- 旧实现复现了额外申请和重复启动。工程回归覆盖 Swift、TypeScript、原生可执行文件与 Electron 审批。原生交互回归在隔离窗口模拟权限生效，检查引导显示及收起、匹配页退到后台、无关页保留和发起方恢复焦点。
- 隔离应用实点验证首次进入、模拟允许、重复进入、切页、关闭。状态来自原生面板，关闭由测试按钮转发。另用已有授权的测试程序只读打开真实录屏设置页，检查标题、引导收起、系统设置隐藏及焦点返回。分别对两项已生效的权限重复调用构建产物。
- 复跑时，原有回答卡片场景的临时遮挡窗偶尔未在规定时间内移除。测试用遮挡窗关闭系统动画，增加移除前的可见性断言，保留原来的移除时限和断言。

### Unverified & Leftovers（未验证与遗留）

未替换日用安装包，未重置或切换真实系统权限。首次手动拖入、系统认证与重启后的完整流程仍需在隔离账号按 [A12](../../../scripts/acceptance/computer-use/verification.md#系统权限和应用审批) 验证。缺少窗口标题或无法识别本地化标题时保留系统设置窗口。

### 📁 Files Modified

- `packages/computer-use/computer-use-macos/native/Sources/ActSpaceComputerUse/{Permissions,PermissionGuide,Session}.swift`
- `packages/computer-use/computer-use-macos/src/index.ts`
- `packages/computer-use/computer-use-macos/native/Tests/ComputerUseTests/ApplicationTests.swift`
- `packages/computer-use/computer-use-macos/src/test/provider.test.ts`
- `scripts/acceptance/computer-use/regression.sh` 和 `regression/{Live,Target}.swift`
- `docs/COMPUTER_USE_VERIFICATION.md` 和 `scripts/acceptance/computer-use/verification.md`
