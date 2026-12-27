## [2026-12-27 17:09] | 桌面主进程共用一份会话和流式处理代码

### Execution Context

- Agent ID 为 Codex，模型为 GPT-6，运行环境为 macOS。

### 用户诉求

解决 main 和 #289 上桌面主进程启动代码超出预算的问题，防止公共代码随两个入口重复增长。

### 改动与原因

- 主进程从 `@actspace/client/desktop-main` 取需要的七个接口。工具预览只打包一次，未使用的渲染端逻辑可以在打包时移除。Host 通信保留独立入口。
- 开发、监听和发布共用同一条 esbuild 命令。发布构建清理旧产物，保留 Web 和渲染端使用的 ESM 入口。
- 桌面依赖检查拦截主进程重新引入完整会话和实时入口。测试核对实际 CommonJS 导出。权限恢复流程和启动预算不变。

### 验证与遗留

- 在隔离数据目录启动真实 Electron，输入框可用前主进程加载的自有代码从 1,095,964 字节降至 978,625 字节。生产部署中 client 的 dist 从 709,040 字节降至 592,887 字节。
- 运行了 client、桌面主进程和依赖检查测试。既有性能基准与独立 sshd 用例在本机默认跳过。Linux 预算由 Ubuntu CI 判定，未做手动 UI 验收或完整安装包体积测量。

### 关键文件

- `packages/client/client/src/desktop-main.ts`
- `packages/client/client/package.json`、`apps/desktop/package.json`
- `apps/desktop/src/main/remote-hosts/`、`apps/desktop/src/main/runtime-v2/`
- `scripts/check-desktop-runtime.mjs`、`scripts/test/desktop-runtime.test.mjs`

### #290 后续 CI 修复

- 用户同意一并修复供应链检查、Windows 发布打包和 macOS 进程优先级测试。锁文件将飞书 SDK 和 wait-on 的间接依赖 axios 更新到 1.22.0。冻结安装、飞书包 23 项测试和本地 HTTP 等待检查通过。
- `scripts/package-evaluation-resources.mjs` 在归档目录中用文件名校验入口，避免 Git Bash 的 tar 把盘符当作远程主机。两项预检测试在旧实现失败，修复后 8 项全部通过。
- `packages/sandbox/sandbox/src/node-ports.ts` 在 macOS 的启动回执写入后，用 nice 在同一 PID 执行命令，避免父进程在等待 shell 启动期间设置其优先级。每次启动只取一次 Host 优先级，工作量与会话长度无关。其他平台和不需要回执的命令保持原流程。
- 旧实现偶发的 -10 在本机未复现。新增测试先验证旧实现过早设置优先级，再验证回执时机、PID 和最终值。macOS 本机 sandbox 79 项通过、4 项 Windows 专用测试未运行。Node 22 并发启动 540 次均在命令内读到 nice 10。实际 Windows 发布和 macOS runner 的结果以 PR 检查为准。
