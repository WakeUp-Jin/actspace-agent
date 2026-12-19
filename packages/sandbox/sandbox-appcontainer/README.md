# @actspace/sandbox-appcontainer

`actspace.sandbox-appcontainer` 是面向 Windows 10 和 11 x64 的独立会话插件。沙箱服务优先探测 [Microsoft ProcessContainer](../sandbox-windows/README.md)（优先级 100），能力不足时再评估 `appcontainer`（优先级 50）。此后端仅支持 `pwsh` 的 PowerShell 7 和 Windows PowerShell 5.1，不支持 Git Bash。审批、取消和超时归通用服务与 Host 管理。启动失败时不会自动换后端或在沙箱外重试。

## 运行约定

Host 通过 `resources.appContainerPath` 提供 `appcontainer.exe` 的绝对路径。未指定时，插件在 `resources.windowsSandboxPath` 指向的 `wxc-exec.exe` 同目录查找它。探测和启动前都要校验同目录的 `appcontainer.exe.sha256`。开发构建的资源目录为仓库根目录下的 `dist/sandbox-components/win32-x64/`。

启动时把 `PSModulePath` 设为解释器自己的 `Modules` 目录。Windows PowerShell 5.1 使用系统自带的程序，在创建工作区驱动器前加载 `Microsoft.PowerShell.Management` 和 `Microsoft.PowerShell.Utility`。PowerShell 7 会额外复制所选安装中的运行时和一组内置模块到只读工具目录。此副本不计入工作区的容量上限。依赖其他模块或用户配置的脚本可能无法运行。

- 在允许写入的目录中选择包含当前工作目录且最接近它的工作区根。工作区和会话临时目录使用独立的临时副本，保留工作目录相对于根的位置。脚本应优先用相对路径。PowerShell 的 `Work:` 驱动器表示工作区，调用 .NET 文件 API 时可用 `[Environment]::CurrentDirectory` 获取当前副本中的原生路径。硬编码的原工作区绝对路径可能无法访问。
- 子进程使用独立用户目录和受限的环境变量。默认 `PATH` 只包含系统目录和所选 PowerShell 目录，不继承 Host 的工具路径。
- Host 提供随包 Python 入口且命令中明确写出 `actspace-python` 或 `ACTSPACE_PYTHON` 时，插件会单独复制核心解释器和标准库、核心依赖及启动脚本。副本对沙箱只读，入口加到本次命令的 `PATH` 并设置为 `ACTSPACE_PYTHON`。例如运行 `actspace-python '.\生成 报告.py'`。仅在下层脚本中引用解释器不会触发准备。扩展层、用户安装的工具及环境变量不随同传入。
- 内置 Python 副本使用独立的快照限额，准备和清理需要额外时间。路径、清单、文件类型或大小不符合要求时，命令准备失败，沿用原有清理流程。
- 系统临时目录本身不能作为工作区。会话临时目录只复制已授权的 `ACTSPACE_SCRATCH`（会话级 `scratchDir` 本身或其子目录），副本内 `TEMP`、`TMP`、`TMPDIR` 和 `ACTSPACE_SCRATCH` 一致，未指定或越界时只提供空白临时目录，其中的文件不会回写。
- 快照限本地绝对路径。两份副本合计最多 8,192 个条目、128 MiB，单文件最多 16 MiB，相对路径最多 48 层。跳过源文件中的硬链接和常见依赖、构建目录（`node_modules`、`.pnpm-store`、`dist`、`dist-electron`、`.cache`、`coverage`），跳过的路径不占条目配额。副本中新建的生成目录按目录报告并跳过，其他改动继续写回。超限错误包含实际值、上限及沙箱外执行申请方式。对目录枚举得到的 `image~1.png` 等名称，核验两端已有路径的真实拼写，无法排除短名别名时跳过该项并在写回结果中报告。其他位置遇到符号链接、目录联接、特殊文件或超限内容会拒绝准备或回写。
- 策略禁止读取或写入的路径和所有层级的 `.git` 内容都不复制。副本中的占位目录只有 Host 能访问，命令无法将 Git 配置或钩子变更写回原仓库。需要 Git 元数据的操作可能失败。
- 只有命令正常以 0 退出且守护恢复没有失败时，才回写新增或修改的普通文件。非零退出、信号终止、取消或超时会丢弃临时更改，`pwsh` 会说明工作区没有改变。
- 删除和重命名不写回。原路径保留，识别出的改名目标（含改名目录下的内容）不会创建或覆盖，其他新增和修改照常预检和写回。按副本的文件身份识别改名，复制后删除按独立的新增和删除处理。新建空目录不写回。`pwsh` 摘要最多列出 10 个跳过项，路径以 `workspace` 或 `scratch` 开头，改名按「原路径 → 新路径」显示。
- 长时间运行的任务在执行期间写入副本，外部编辑器不会实时看到这些变化。回写前同时检查两份副本，核对原文件身份和摘要。原文件已被外部修改或新文件名发生冲突时，预检会拒绝写入。写入时保留已有文件的访问控制列表。各文件依次同步，写入失败时逆序恢复本次修改的内容，移除本次新建的文件和空目录。遇到并发修改或恢复失败时，报告可能不一致的路径。进程崩溃不在回滚保障范围内。
- 命令及其子进程均按离线方式运行。即使请求的网络模式是 `unrestricted`，此后端也会收紧到禁止网络。本地回环服务、联网下载和依赖在线认证的命令可能不可用。

## 验证

`pnpm --filter @actspace/sandbox-appcontainer exec vitest run src/test/workspace.test.ts` 使用合成目录验证快照、冲突、路径限制与清理，可以在三端运行。原生隔离需要在 Windows 上另行验证。

在 Windows x64 准备好随包组件后运行 `pnpm --filter @actspace/sandbox-appcontainer test`。将环境变量 `ACTSPACE_TEST_APPCONTAINER` 设为 `1` 可强制检查原生运行条件，缺少组件或平台不符会使测试失败。其他平台默认跳过原生测试。将 `ACTSPACE_TEST_BUNDLED_PYTHON` 指向解压包的 `resources/app/runtime/python` 可加测真实解释器、中文文件、核心依赖和非零退出。`src/test/python.test.ts` 在三端使用合成目录验证复制范围和拒绝条件。

测试从 `SystemRoot` 定位系统自带的 Windows PowerShell 5.1，若 PATH 中有运行时完整的 `pwsh.exe` 则同时运行 PowerShell 7。用例在新建的临时目录内创建含中文、空格、直单引号和弯单引号的路径，检查父子进程的文件访问、成功回写、退出码、取消及超时后的进程与副本清理。网络用例只连接测试进程在本机创建的临时回环监听端口。测试不更改已有用户目录和系统目录的权限。
