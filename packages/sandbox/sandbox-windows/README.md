# @actspace/sandbox-windows

会话插件只在 Host 报告 `win32` 时注册 `windows` 后端。工具审批、后端选择、超时和取消由上层负责。插件不寻找解释器，不负责选择 PowerShell 或 Git Bash。macOS 和 Linux 仍使用各自的后端。

## 主机要求

Windows x64 构建先执行 `node scripts/prepare-windows-sandbox.mjs`。脚本从 MIT 许可的 [Microsoft MXC 1.2.0](https://github.com/microsoft/mxc/tree/v1.2.0) 提取并校验独立的 `wxc-exec.exe`，将它和 `LICENSE.md` 放在仓库的 `dist/sandbox-components/win32-x64/`。Host 把已发布资源或开发目录中该程序的绝对路径写入 `resources.windowsSandboxPath`。运行时无需另装 SDK、DLL 或系统服务，也不使用 PATH 中的同名程序。

系统需要支持 [原生 ProcessContainer](https://github.com/microsoft/mxc/blob/v1.2.0/docs/backends/process-container/os-version-support.md) 和路径拒绝规则。程序每次准备启动都校验 SHA-256，并使用 `--probe` 检查实际请求。Windows 10 上即使基础探测退出码为 0，返回的 JSON 也可能指明 PSEC 不可用。该状态不会启动命令。缺少组件、能力不足或策略校验失败时不得自动在隔离外重试。

## 策略与限制

- 仅将工具给出的可写目录交给 MXC。解释器目录只读，Git for Windows 的 `bin/bash.exe` 还需要读取其安装目录。系统的其他可读范围受 [BaseContainer 文件策略](https://github.com/microsoft/mxc/blob/v1.2.0/docs/backends/process-container/filesystem.md) 约束。
- 按 [MXC 策略格式](https://github.com/microsoft/mxc/blob/v1.2.0/docs/schema.md#filesystem-policy) 同时禁止读取和写入受保护路径。因此可写工作区内的 `.git/config` 和 `.git/hooks` 也不可读，依赖这些路径的 Git 操作可能失败。遇到卷根授权、拒绝目录内的子目录授权或指定只读白名单，直接拒绝请求。
- 支持禁止网络或不限制网络。域名白名单、端口例外、上游代理策略、凭据注入和 CPU、内存限制均不支持。
- 只传 Windows、解释器和 ActSpace 必要的环境变量。禁止网络时忽略代理，允许网络时拒绝含凭据的代理地址。运行需要 `SYSTEMROOT` 和 `LOCALAPPDATA`。请求通过 `--config-base64` 传给执行器，超过 30,000 个编码字符会拒绝执行。Base64 不提供保密性，禁止记录完整启动参数或向命令参数中写入凭据。

## 验证

`pnpm --filter @actspace/sandbox-windows test` 在各平台运行策略、能力和插件生命周期测试。Windows x64 准备好组件后还会调用原生程序。在不支持 PSEC 的机器上验证拒绝执行，在支持的机器上使用临时目录与合成文件，检查父子进程都能写入工作区且不能访问受保护路径。设置 `ACTSPACE_TEST_WINDOWS_SANDBOX=1` 会把缺少组件或无法隔离视为测试失败。此开关适用于要求验证原生隔离的 Windows 测试机。
