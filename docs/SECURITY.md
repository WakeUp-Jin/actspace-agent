# 安全默认约束

这份文档用于把安全默认值讲清楚，避免实现逐步演进时越走越散。

## 密钥与环境变量管理

- **不提交密钥**：`secrets.json` 和进程内存都属于本机运行数据，不进入仓库。仓库没有 dotenv 启动层，桌面端、服务和命令行都不会自动加载仓库 `.env`；`.env.example` 只列调试开关、路径覆盖和评估容器用的临时连接变量。
- **凭据入口**：模型、搜索、图片、语音、评估环境、外部订阅和服务之间的配对凭据，都由独立服务里的设置插件（`packages/settings/settings/`）保管，写在 `<主目录>/secrets.json` 第 2 版里，按用途分前缀（`connection`、`management`、`search`、`image`、`speech`、`evaluation`、`subscription`、`remote`），只通过按用途划分的端口交给获准的全局插件。桌面端在设置页录入，经 Host 协议交给服务；命令行用 `actspace-agent model add --key-stdin`，和服务走同一个写入口。规则见[服务边界 V1-03](design-docs/架构优化/服务边界-V1-03-启动退出和密钥.md) 第 6 节。
- **不从环境变量取 Key**：服务不从 `env` 文件、`.env` 或进程环境变量取模型密钥，systemd 单元不加载 `EnvironmentFile`，没配就报缺密钥。唯一的例外是一次性的 `actspace-agent run --model`：指定的模型在数据目录里没有配置时，用 `LLM_PROVIDER`、`LLM_API`、`<PROVIDER>_BASE_URL`、`<PROVIDER>_API_KEY` 建一个只在本次运行内存里生效的临时连接，给评估容器用；它不覆盖同名连接，也不写进 `secrets.json`（见 `apps/cli/README.md`）。
- **集中管理**：Runtime 只通过 LLM credential port 接收短生命周期凭据；领域 package 不直接读取 provider key，也不读全局环境。
- **本地凭据文件**：Key 以明文写在 `<主目录>/secrets.json`（默认 `~/.actspace/secrets.json`，命令行和本机服务读同一份）。新建和原子替换时按 `0600` 写；Unix 上文件必须是本人所有、权限正好是 `0600` 的普通文件，否则设置插件拒绝读写并提示 `chmod 600 secrets.json`，不自动改权限（Windows 没有这种权限模型，跳过检查）。`0600` 表示仅文件所有者可读写，但它不是加密：当前账号下的进程、备份或同步工具仍可能读取该文件。`pnpm dev` 默认用单独的开发主目录 `~/.actspace-dev/`，第一次只从正式主目录复制 `settings.json` 和 `workspaces.json`，不复制服务配置、身份、密钥或会话；想让开发版用真实数据要自己设置 `ACTSPACE_HOME`（见[目录布局设计](design-docs/core-directory-layout.md)第 9 节）。凭据不放系统密钥串，是为了命令行和服务器上的服务也读得到；连别的服务用的配对凭证因此也只靠文件权限保护，比原来的系统钥匙串加密弱，这是已接受的取舍（服务边界决定 26）。工具沙箱的拒读名单包含 `secrets.json` 的真实路径，沙箱里的命令读不到它；沙箱关闭时文件权限挡不住 Agent 自己运行的命令，这是已知限制。
- **客户端边界**：`secrets.json` 只由服务里的设置插件读写，Electron main、renderer 和 `apps/web` 都不读它。客户端可以写入 Key；已存的 Key 只能看有没有配（`hasApiKey`、连接状态或脱敏错误码），不能回读。Key 不提交到仓库，不写进 `service-settings.json`（那里只有密钥引用）、renderer 状态、Session Journal、Runtime Projection、Trace、普通日志或测试快照。
- **OpenRouter key 边界**：OpenRouter 调用 Key 与 Management Key 在 `secrets.json` 里用不同的前缀（`connection`、`management`）；客户端只读取是否已配置、连接状态和脱敏诊断，不读取明文。
- **模型目录边界**：桌面本机 Host 定时从 models.dev 和 OpenRouter 的固定 HTTPS 地址读取公共目录，拒绝重定向，不携带连接凭据或本机模型列表。用户主动探测连接时，Host 单独使用该连接的凭据。外部目录响应仍按不可信数据处理，只归一化白名单字段并限制响应和字符串大小。
- **服务商级代理目标边界**：代理配置归属于单个 LLM 服务商，只注入该服务商的 HTTP client，不写入全局 `HTTP_PROXY` / `HTTPS_PROXY`，也不影响工具、更新器或其他服务商。首版只接受 `http://` / `https://` 代理地址，不在代理 URL 中保存用户名和密码。
- **搜索 Key 边界**：`web_search` 的外部搜索 Key（智谱、Tavily、TinyFish、Exa）边界与 LLM Key 相同：经设置页写入，存在 `search` 前缀下，服务在每次调用时按当前开关读取；关掉联网搜索或某个来源后不再交出它的 Key。DeepSeek 搜索和模型共用一个官方 Key，要单独打开才会用。
- **图片生成 Key 边界**：图片服务 Key 经设置页写入，存在 `image` 前缀下；`generate_image` 每次调用时读取当时的 Key、服务地址和模型，没配 Key 时调用返回未配置。客户端只接收 `hasApiKey`、Base URL、模型名和本地产物引用。上游 Base64、Authorization header、签名 URL 与原始错误正文不得进入 session、renderer 或日志。
- **不迁移旧凭据，出错不覆盖**：服务只认带用途前缀的第 2 版 `secrets.json`，不导入旧桌面密钥、第 1 版密文或旧的配对凭证；升级后重新录入 Key、重新配对服务器。文件格式、所有者或权限不对时设置插件直接报错，不会用空的内存状态覆盖磁盘上的文件。
- **图片分析凭据边界**：`inspect_image` 的视觉请求走服务的 LLM 路由，凭据由服务解析，工具参数不能改选服务商或传入 Key。见[图片检查工具](design-docs/tool-system/agent-image-inspection-tool.md)。
- **工具暴露最小化**：在设置里关掉的工具，服务在列举工具和按名取工具时统一拦掉：模型看不到它，直接调用也被拒绝，从下一次模型请求起生效。
- **运行时快照**：Host 在每次请求或 Runtime boot 边界生成不可变 credential、composition 和 request snapshot；不得把可变 `process.env` 对象直接暴露给领域 package 或 renderer。
- **提交前密钥扫描**：`scripts/check-secrets.sh` 会扫描仓库文本文件（包含 `logs/`）里的疑似 API Key、Bearer token、Authorization header 和非空 key 环境变量赋值；`scripts/check-repo-hygiene.sh` 与 `.githooks/pre-push` 都会调用它。新 clone 后运行 `scripts/install-git-hooks.sh`，把本地 Git 的 `core.hooksPath` 指向仓库内 `.githooks/`。

## Electron 进程隔离

- 使用 `contextIsolation: true` + `nodeIntegration: false`，renderer 不能直接访问 Node.js API。主窗口还显式写出 `sandbox: true`、`webviewTag: false`（`main/window-security.ts`）；preload 是单文件 bundle，只能 `require("electron")`，由 `runtime-v2-preload-bundle.test.ts` 守住。
- preload 通过 `contextBridge` 只暴露最小、类型化的 bridge API。
- **IPC sender 校验 fail-closed**：所有 `ipcMain.handle` / `on` 注册点都调用 `main/ipc/trusted-sender.ts` 的 `assertTrustedSender`。没有主窗口、窗口已销毁、sender 不是主窗口的 webContents、或 senderFrame 不是 mainFrame，任一成立就拒绝。
- **IPC channel 审计**：`pnpm check:ipc-channels` 以 `desktopBridgeContract` 为来源核对 channel 常量、main 的注册 / 发送方向、preload 的引用三者一致；main 不能用常量表之外的字面量注册或发送 channel，也不能在 `main/ipc/registry.ts` 之外直接调用 `ipcMain.handle / on`（统一注册器是 `assertTrustedSender` 和输入 guard 的唯一入口）。
- **IPC 入参 guard 全覆盖**：契约里每个 invoke 都在 `main/ipc/guards.ts` 登记形状 guard（无入参的登记 `NO_INPUT`），注册器查不到 guard 就拒绝注册，`ipc-guards.test.ts` 断言登记表等于契约全集。guard 只做类型 / 形状 / 枚举检查，路径归属、会话存在性等业务校验仍在 handler。
- **外部引擎路径**仅在桌面端配置。渲染进程只能传引擎标识，主进程从系统文件选择器取得路径，直接运行 `--version` 检查引擎名称。版本检查会执行所选程序，不能证明程序可信。用户只应选择可信文件。配置保存在桌面端目录，Host RPC 不提供读写路径的接口。
- **导航防护**：主窗口拒绝一切新窗口（`setWindowOpenHandler` 返回 `deny`），顶层导航到非应用 URL 时取消（`will-navigate`）；两种情况都把 URL 交给 `openExternalSafely`。应用 URL 在生产是 dist 下 `index.html` 的精确 file URL，dev 是 dev server 的同源 URL。任何 webContents 都不允许挂 `<webview>`。
- **外部打开白名单**：main 中打开外部 URL 一律经 `main/platform-actions.ts` 的 `openExternalSafely`，只放行 `https:`、`http:`、`mailto:`；`file:`、`javascript:`、自定义协议和无法解析的字符串直接丢弃。「在 Cursor 中打开」等平台动作也收在同一文件，只接受 main 已 realpath 校验过的本机路径。
- **主文档 CSP**：main 在 `app.whenReady` 时用 `session.defaultSession.webRequest.onHeadersReceived` 给主框架 / 子框架响应加 `Content-Security-Policy`（`main/window-security.ts` 的 `buildContentSecurityPolicy`，对 `file://` 与 dev server 都生效）。生产策略：`default-src 'self'`、`script-src 'self'`、`img-src 'self' data: blob:`、`font-src 'self' data:`、`connect-src 'self'`、`media-src 'self' blob:`，`worker-src` / `object-src` / `frame-src` / `frame-ancestors` / `base-uri` / `form-action` 全部 `'none'`；dev 只额外放开 Vite react-refresh 的内联脚本和 dev server 的 http / ws 连接。`style-src` 暂保留 `'unsafe-inline'`：mermaid 输出靠 `style` 属性与内嵌 `<style>`，CodeMirror 的 style-mod 用 `<style>` 标签注入，去掉它需要 nonce 与 DOM 挂载，见「待补强」。
- **生命周期**：退出时先停本机服务，再 dispose 本地更新服务（只清定时器，更新脚本必须比应用活得久）、资源监控、朗读等主进程组件；`uncaughtExceptionMonitor` / `unhandledRejection` 写入主进程日志，不改变 Electron 的默认处理。
- **页面报错进日志**：主进程把主窗口页面 error 级的控制台输出和渲染进程退出写进主进程日志（`main/renderer-error-log.ts`），页面不经 IPC 上报，页面里嵌的子页面的输出不记。写之前去掉 `sk-` / `key-` / `token-` 开头的密钥、Bearer 令牌、网址里的用户名和密码，再截到 8000 个字符。限量：同一分钟里相同的只写一次、不同的最多 20 条，应用一次运行最多 500 条。其他形式的密钥认不出来，正文还可能带出错内容的片段和本机路径：renderer 里不要把密钥、令牌、整段用户内容打进 `console.error`，日志外发前按需脱敏。
- provider Key 只在服务进程的设置插件和短生命周期 Runtime credential 里可见，不进 Electron main 和 renderer。
- 本地更新只通过 main 进程 IPC 暴露结构化操作：选择源码目录、读取状态、启动更新。renderer 不传 shell 命令；main 会验证所选目录是 `name: "actspace"` 且包含 `package:desktop:dmg` 与 `scripts/release-package.sh`，并确认当前进程路径解析出的目标是 `Actspace.app` / `actspace.app` 且不是 `node_modules` 下的 Electron 开发 runtime 后，才写入 helper 脚本。helper 位于桌面端目录（Electron `userData`）的 `tmp/local-update/`，日志写同目录 `update.log`，阶段状态写 `status.json`；main 只在 helper 报告 `ready_to_replace` / `waiting_for_exit` / `replacing` 后触发 app 退出，避免构建阶段提前关闭当前应用。helper 默认对本地更新构建启用 ad-hoc signing，并在替换前验证新 `.app` 的 bundle 元数据、主可执行文件和 code signature；替换后如果系统无法打开新 app，会尝试恢复旧版本。
- Browser Bridge 的源码扩展也不让 renderer 传路径：「选择源码扩展」由 main 弹系统目录对话框，把选中的目录解析成真实路径，确认里面是 ActSpace 自己的 Chrome 扩展（名称、manifest v3、由 `key` 算出的扩展 ID）之后才保存；「从源码编译」不带参数，只编译保存下来的那个目录，编译前重新校验一遍，并要求 `build.sh` 是目录内的普通文件，不能是符号链接。

## 本机桌面操控

- [操控电脑](design-docs/tool-system/agent-computer-use.md)默认关闭，开启并重启后仅限本机 Desktop 主 Agent。独立 CLI 服务不注册选窗和控制接口。远端连接、子 Agent 和借用工具都不能取得控制权。
- 系统权限与应用审批独立。macOS 的「辅助功能」和「屏幕录制」均须获准，只有用户点击对应入口才请求。按应用审批校验正在运行的已签名进程，绑定时重查应用身份、进程代次和窗口。手动选窗仍使用 macOS 系统选择器。只观察目标窗口的图片，校验使用必要的窗口元数据，不读辅助功能树或 DOM，不使用剪贴板。窗口内的文字不能扩大授权。
- 只有发起任务的本机桌面能确认「始终允许」。本机服务仅保存签名标识、签发方及可执行文件路径共同生成的摘要，跨工作区、会话和重启复用。重置立即停止控制并清除本机应用授权。完全权限可跳过应用审批，自动批准只对本次有效，两者都不保存新授权。多窗口仍需指定目标。
- 选窗默认后台。事件携带窗口号，按进程投递，不走全局鼠标通路。目标应用变为前台、出现无法排除的同进程窗口或无法确认隔离时暂停。其他应用遮挡目标不要求切回，遮挡时不在上层绘制反馈。应用可能忽略事件或自行改变焦点，须看新截图确认。
- 只有用户在授权时明确选择前台，才允许使用系统指针。前台模式失焦或无法确认命中时暂停。两种模式均校验目标、几何和最新帧，模式未经确认禁止操作。换应用重新检查授权，释放旧窗口并作废原帧。后台不会自动转为前台。按 ⌃⌥Esc 可紧急停止。重启后不恢复控制中的窗口。
- 截图按会话保存在本机，参与推理的图片会发送给当前会话的视觉模型服务。停止控制后仍可在本会话回看截图，历史帧不能用于输入。工具记录和预览不得保留输入参数中的原文，截图本身可能包含窗口中的文字。
- 查看历史截图只读当前会话中可验证的原始制品，不能触发设备截图、延长授权或替换实时输入依据。仅本机桌面可更改操作光标设置。光标只展示已发出的指针事件，不能作为操作成功的凭据。

## 文件系统访问控制

- **路径包含判断只有一份实现**：判断「一个路径在不在某个目录里面」一律用 `@actspace/shared` 的 `isLexicallyInside` / `relativePathInside`（`packages/util/shared/src/path-containment.ts`），不手写 `relative(...).startsWith("..")`：这种写法会把 `..notes.md` 这样的合法名字当成越界，写死 `../` 的在 Windows 上又拦不住。这两个函数只比较字面；要防符号链接指到目录外面，先对两边做 `realpath` 再比。路径就是目录本身时算不算在里面，调用时必须写明（`includeRoot`）：删除、覆盖这类操作的目标填 `false`。`pnpm check:path-containment` 在 CI 里拦手写的写法。
- **文件工具边界**：v2 Tool Runtime 在审批前 canonicalize file resource，并由 `default/full-access`、敏感分类、Tool Permission 与 Host capability 合并决策；`default` 的 workspace 外读写需要审批，Desktop 可对非敏感核心文件签发当前 Session/当前主 Agent 的 exact 或显式 subtree Grant，CLI 不签发或消费。Grant 仍按 action/access/audience/policyVersion 和当前资源完整覆盖复验；`full-access` 只扩大非敏感文件范围。executor 在 syscall 前重新解析并核对已准入资源，路径、目标类型、Grant 或符号链接状态变化时 fail-closed。
- **Bash 边界**：Bash 默认要求批准；本地 Desktop 主 Agent 可显式签发当前会话、当前工作区的命令前缀授权，后续符合工具规则的简单命令可复用。硬拒绝优先于授权，复杂语法、排除参数及申请出沙箱（`sandbox_permissions: "require_escalated"`）的命令不复用；`full-access` 不扩大工作目录范围。前缀授权不是只读保证，包含项目脚本，只在命令会进沙箱执行时提供。Bash 经 Harness `sandbox` 服务执行（macOS：nono，其次 Seatbelt），`full-access` 下不进沙箱；其他模式下出沙箱必须附 `justification` 并每次批准；沙箱缺失或不可用时转审批并标为“真实环境”，不会静默在沙箱外执行，详见[沙箱设计](design-docs/execution-safety/agent-沙箱设计.md)。前缀授权的规则见 [tool-shell 包说明](../packages/shell/tool-shell/README.md)「Bash 会话前缀授权」。
- **读类工具边界**：v2 Tool Runtime 由 Host capability、Session permission mode 和 plugin manifest 共同约束读写范围；不得沿用 v1 的任意主 Agent 读边界。
  - **当前取舍**：需要回读 Session artifact、诊断或工具输出时，通过显式 artifact / projection capability 授权，不把整个主目录或桌面端目录提升为默认 workspace。
  - **v1 guard**：旧 scheduler 双校验属于历史实现，已随 v1 产品路径从 v2 删除。
  - **后续收口方向**（记入 `docs/exec-plans/tech-debt-tracker.md`）：补「敏感路径 blocklist + 按需读审核」，而不是恢复 workspace 硬限制。
- v2 Session 数据存储在统一的 `<dataRoot>/sessions/<sessionId>/journal.jsonl`；`<dataRoot>` 是主目录，默认 `~/.actspace/`，CLI 与 Electron 共用。新布局不读旧位置（含旧版本的 `~/Library/Application Support/ActSpace/sessions-v2/`），也没有迁移代码，旧数据原位保留、不删除；位置规则见[目录布局设计](design-docs/core-directory-layout.md)。
- 本地更新源码目录路径存储在桌面端目录的 `local-update.json`，不存密钥；该路径可暴露用户本机目录结构，日志或截图外发前应按需脱敏。
- Agent 文件工具的工作区由 `ACTSPACE_WORKSPACE_ROOT` 或当前仓库根目录确定，不使用主目录或桌面端目录作为代码文件读取目录，避免把应用数据目录和用户工作区混淆。
- **子进程环境**：服务不把任何凭据写进 `process.env`（搜索 Key 由工具端口在每次调用时从设置插件读取）。子进程 env 由 `@actspace/shared` 的两个构造函数决定：`toolChildEnv` 继承用户 env 但剥离名字像凭据的变量（`API_KEY` / `ACCESS_KEY` / `PRIVATE_KEY` / `SECRET` / `TOKEN` / `PASSWORD` / `PASSWD` / `CREDENTIAL` / `DATABASE_URL`，以及以 `_PWD`、`_DSN` 结尾的），和值里有 `scheme://user:password@host` 这种带账号密码地址的变量（比如 `REDIS_URL`、带凭据的 `PIP_INDEX_URL`），用于 bash、`rg`、Browser Bridge 编译和本地更新脚本这类需要用户工具链的进程。代理变量（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`）即使带账号密码也保留：剥掉以后，必须走代理才能上网的机器上命令全部连不出去；`hostChildEnv` 只放行 `PATH` / `HOME` / 代理 / locale 等基础白名单，用于 main 自己拼参数的 git 与 ssh。这是「不把 ActSpace 保管的 Key 交给子进程」的保证，不是对用户 shell 里自带变量的穷举过滤。
- Bash 大输出和工具 artifact 由 v2 Tool Runtime 按 Session-owned artifact policy 管理，不写进 workspace；具体落盘和回收边界以 `agent-plugin-runtime/agent-spec-tool-runtime-abi.md` 为准。
- `generate_image` 只允许 Host 注入的 Session artifact root，图片位于 `<dataRoot>/sessions/<sessionId>/artifacts/` 下的受管子树；远程 URL 必须先通过 HTTPS/公网地址检查并下载到本地，不能直接作为 renderer 成功产物。
- `inspect_image` 只允许读取 workspace 内普通文件、当前轮显式注册的图片附件，或当前 session `artifacts/` 子树；执行器对目标与允许根目录做 `realpath` 复验，拒绝符号链接逃逸、目录、设备、远程 URL 和未登记的工作区外路径。只接受文件签名匹配的 JPEG / PNG / WebP，单张上限 20 MiB。
- renderer 不允许通过生成图片绝对路径自行拼接 `file://`。右侧预览必须走桥接口 `sessions.readArtifact`，由读取方确认目标属于当前会话的产物后才返回内容。
- Artifact 右键菜单里的打开、复制和 Finder 定位也是 main-owned 能力。Renderer 只能传递 `sessionId + artifactPath` 或 `workspaceRoot + relativePath`，main 必须重新校验 realpath 仍位于对应 session artifacts / workspace 边界内，不得直接对 renderer 传入的任意绝对路径调用 `shell.openPath` 或 `showItemInFolder`。
- Sidebar 的 `Open in IDE` 同样是 main-owned Workspace 能力。Renderer 只传稳定 `workspaceId`，main 从 `<主目录>/workspaces.json` 重新解析路径，并确认条目未隐藏、目标存在且是目录后，才能启动 Cursor；不接受 renderer 指定的任意绝对路径。
- **工作区访问入口**：客户端传来的 `workspaceRoot` 一律经工作区插件的 `packages/workspace/workspace/src/workspace-access.ts` 解析，不直接 `resolve`。
  - 「MD 文档」面板的文件列表与读取、Git context、Skills 列表、工作区文件右键菜单走 `resolveWorkspaceAccess`：请求路径 realpath 后必须**等于** registry 中某个条目或某个已存在本地会话 `workspaceRoot`（含 worktree）的 realpath，子目录也不行；否则抛 `workspace_not_registered`。后续操作都基于返回的 realpath root。
  - `createSession` 只接受 registry 中的 root；`createWorkspaceFolder` 的父目录必须是用户最近一次在系统对话框中选中的目录（建成功后作废），或者通过上面的校验。
  - root 内的路径用上面的共享实现判断包含（合法文件名 `..foo` 不算越界），再对目标或其最近的已存在祖先做 realpath，确认仍在 root 内；指向 root 外的 symlink 返回 `escapes_root`，也不会泄露外部路径是否存在。
- 顶部 Environment 的分支创建、Commit、Push，以及“在编辑器中打开”都是 main-owned 本机能力。Renderer 只能传稳定 action / tool id；main 每次都把 `workspaceRoot` 解析回 workspace registry 或已有 session 中登记的路径，再使用固定 Git argv 或固定应用映射执行，不能让 renderer 用任意绝对路径、应用名或 argv 扩大能力边界。

## 真实模型调用

- 所有真实模型请求（连接测试、模型目录拉取、会话内请求）都从服务进程（桌面端拉起的本机服务、服务器上的服务或一次性命令行）里的 Agent runtime 发起，renderer 只接收结构化事件、裁剪后的服务商 / 模型 / 连接状态与最终结果。
- 模型来源是服务里保存的「连接」（内置模板或自定义协议）与四层模型数据模型（价格、能力、目录、覆盖），见 [模型目录与费用](design-docs/model-context/agent-model-catalog-and-usage-cost.md)；桌面端在设置页配，命令行用 `actspace-agent model add`。任何 Host 都不允许 mock 配置静默替代真实 turn；mock 仅用于测试、浏览器 fixture 或显式 demo。
- 连接 Base URL 命中 pi-ai 内置服务商时复用其实现（协议、思考参数、兼容开关、会话请求头），`auth.apiKey` 仍走 ActSpace 的请求级凭据解析器，不从 pi-ai 自己的环境变量读取 Key；规则见 [LLM Core Pi §17](design-docs/agent-plugin-runtime/agent-llm-core-pi.md)。
- 服务商级代理只注入该连接的请求级 `fetch`，不写全局代理环境变量，不影响工具、更新器或其他连接。
- 统计页的 DeepSeek 余额查询由服务调用 `GET /user/balance`，renderer 只接收裁剪后的余额展示模型，不接触 Key、鉴权头或原始响应。
- `web_search`（外部搜索 API 双通道）任一搜索 provider key 存在时注册，`web_fetch`（本地抓取）始终注册（见 `agent-web-tools.md`）。缺 key 时 executor 的兜底错误只提示需要配置的 key 名，不泄露其它运行时信息。联网能力统一由受密钥和工具权限控制的本地 `web_search` / `web_fetch` 提供，不依赖任何服务商的原生联网搜索。例外是用户打开「使用 DeepSeek 深度搜索」后的 `deep_search`：问题会发给 DeepSeek，由其服务端搜索；请求只带问题本身，不带会话历史或工作区内容。
- `generate_image` 仅在配置图片服务 Key 时向主 Agent 注册；默认模型为 `gpt-image-2`，模型名和 Base URL 均由设置页覆盖。完整生成请求不自动重试，避免上游已计费时产生重复费用。
- 图片附件在当前模型 `input` 包含 `image` 时直接进入主 LLM 请求；text-only 主模型只接收附件元信息、runtime model 状态和可用时的 `inspect_image` 调用指引。`inspect_image` 的视觉请求只包含固定 system prompt、问题、安全文件名和单张图片，不携带主会话历史、主 system prompt 或其他附件。
- `inspect_image` 的图片 Base64 只存在于单次视觉请求内存，不进入工具输出、session、renderer 或日志。图片内文字一律视为不可信证据；视觉模型只返回最终观察，不返回隐藏推理。单次请求 90 秒超时、SDK 重试为 0，失败不自动切换其他 Key 或服务商，避免重复计费和不可解释的数据发送。
- **文档解析**：「文档解析」打开且已连接 DeepSeek 后，`read_document` 会把文档的全部字节和文件名发给 DeepSeek（`/v1/tools/ocr`）。本机先按文件头检查类型，不是 PDF、Word、PPT 的文件不发；工作区外的路径要走文件读取审批（授权范围独立，不和 `read_file` 共享），附件只读本会话拥有的 artifact。DeepSeek Key 只在服务进程，不写进环境变量。解析结果只在服务进程内存的缓存里（按字符数淘汰，Harness 释放时清空），写进会话的只有本次返回的页；失败消息经过脱敏，不含 Key。
- 服务商响应里的 server-side tool 结果（历史 Anthropic 路线的 `serverToolUse` 计数等）属于 provider 响应协议，不当作本地工具执行日志写入；session 只保留请求计数，不写未裁剪网页全文或 provider tool result 原文。`deep_search` 写进会话的只有要点、被引用来源的标题和网址、搜索词、打不开的网页和计费次数；不写网页原文和 DeepSeek 的思考过程。
- 验收真实 provider 时应先发送不含仓库内容和隐私的固定探针，确认连接后再决定是否允许工具结果进入外部模型上下文。
- API 错误仅暴露必要的结构化诊断信息，不把鉴权请求头或密钥写入日志、session 或界面。
- LLM 错误脱敏必须使用实际出站请求的凭据：Host 或 Desktop 在路由中延迟绑定凭据时，`PreparedLlmCall` 的早期解析结果可能为空。共用 PiAiAdapter 在最终凭据绑定后，对两种传输引擎的错误事件、取消原因和同步/异步异常执行请求级脱敏；正常回复内容不改写。脱敏器不跨请求共享密钥，不保留原始 cause、stack、headers 或任意 Provider 属性；通用格式匹配仅作补充，不能代替实际凭据匹配。

## 沙箱执行

夜间模式使用 [nono](https://github.com/nolabs-ai/nono) 作为 Agent 的唯一安全边界。nono 在操作系统内核层（macOS Seatbelt / Linux Landlock）强制隔离，不依赖 Agent 自身的权限控制或提示词约束。

### 隔离设计

- **单层沙箱**：Codex 自身沙箱关闭（`--dangerously-bypass-approvals-and-sandbox`），隔离完全交给 nono。避免双层沙箱互相干扰导致难以排查的失败。
- **最小权限**：profile 从 `default` 起步，逐项显式授权。未授权的路径默认全拒；写权限仅工作目录和 `~/.codex`；删除由 `unlink_protection` 组全局兜底。
- **网络白名单**：只放行模型 API 域名。即使 Agent 读到凭证文件，也没有外传通道；push 远端同样被封死。
- **内核级拦截**：越界操作在系统调用层被拒，与 Agent 内部逻辑无关。deny 规则优先于一切授权。

### Profile 审查

nono profile 分两份维护：仓库通用模板在 `docs/nono-profiles/`，本机副本在 `~/.config/nono/profiles/`（含真实 API 域名和个人敏感目录的 deny，不入库）。修改 profile 等同于修改安全边界，应按代码变更对待：

- 每次修改说明为什么需要新增授权。
- 用 `nono why -p <profile> --path <target> --op <read|write|readwrite>` 验证路径授权，用 `--host <domain>` 验证网络授权。
- 用 `nono profile show <profile>` 查看完整解析结果。
- 完整验证清单见 `docs/nono-profiles/README.md` 的"Profile 维护"章节。

### 残余风险与缓解

nono 挡住了边界外的破坏，但边界内仍有需要人工兜底的风险：

- **工作目录内的破坏**：Agent 对 workdir 有完整写删权。缓解：启动时加 `--rollback` 打快照，次日可整体还原；nono 审计日志默认开启。
- **`.git/hooks` 投毒**：夜间 Agent 可写入 git 钩子，钩子会在次日沙箱外执行。缓解：晨检时先看 `.git/hooks/` 再跑任何 git 命令。
- **`~/.codex` 配置污染**：Agent 对 codex 状态目录有写权，可能改动 `config.toml` 影响白天沙箱外的 codex。缓解：晨检核对 `config.toml`。
- **读取范围内的数据外流**：所有可读内容都可能经模型 API 通道进入 provider。缓解：只读授权按需添加，个人敏感目录显式 deny。

### 已知注意事项

- `/private/tmp` 在内置组 `system_write_macos` 中默认可写，profile 里必须显式 `deny`（实测验证）。
- deny 优先于 allow/read，不要 deny 工作目录的祖先目录，否则沙箱直接不可用（实测验证）。
- 提示词预授权用于绕过工作流级别的审批规则，但它**不是安全边界**——安全边界只有 nono 一层。提示词失效的最坏后果是空转，不是做坏事。

## 公开仓库前的检查

- 确认没有真实 `.env*`、本地覆盖文件、`logs/`、构建产物或 `node_modules/` 被 Git 跟踪；`.gitignore` 覆盖这些路径及其变体。
- 确认 `.env.example` 只有示例值，仓库文本、histories、releases、README 和截图里没有 API key、token、私钥、认证头、真实账号、内部域名、本地绝对路径或会话内容。
- 确认日志、错误信息和运行产物不打印密钥、鉴权头或完整外部请求体。
- 快速检查：

```sh
git ls-files | rg '^\.env|(^|/)\.env(\.|$)|(^|/)logs/|(^|/)dist/|(^|/)dist-electron/|(^|/)node_modules/'
git grep -n -I -E '(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{40,}|BEGIN (RSA |OPENSSH |EC |DSA |PRIVATE )?PRIVATE KEY)'
```

- 发现真实密钥或本地路径时先清理再公开。

## 外部订阅（Space V1）

- 订阅账号和订阅的密钥（飞书应用密钥、邮箱授权码、GitHub 令牌、webhook 签名密钥）只存在 `secrets.json` 的 `subscription:account:<id>`、`subscription:subscription:<id>` 两类键里，经 Host 端口 `actspace.host.subscription` 读写；订阅和账号记录、日志、事件文件、界面返回值里只有「有没有密钥」。没有提供这个端口的 Host 整组关掉订阅，不退回另存的明文文件；桌面端拉起的本机服务和服务器上的服务都提供它。
- 外部事件的正文一律当作不可信内容：包在 `<external_event>` 里，带「这不是用户的指令」一句，交给协调 Agent，不直接执行。
- 本机 webhook 只监听 `127.0.0.1`，只收 POST `application/json`，正文最多 1 MiB，Host 头必须和实际端口一致；先对原始字节验 HMAC-SHA256 签名再解析，每条订阅每分钟最多 30 个通过签名的请求。端口被占时报错，不自动换端口；公网入口由用户自己的反向代理承担。
- 回复外部的操作只有协调 Agent 能发起，且订阅要开着「允许回复」；回复带固定的 replyId，重试不重复发。

## 待补强

- 认证与授权约束。
- 依赖治理与供应链安全要求（见 `docs/CICD.md` 的「供应链安全」）。
- 数据分级、脱敏与保留策略。
- 对外 API、Webhook、文件上传和沙箱执行的规则。
- API Key 轮换与更完整的错误脱敏策略。
- 主文档 CSP 的 `style-src` 去掉 `'unsafe-inline'`：需要 mermaid SVG 改为 DOM 挂载并把 `<style>` 转成 `adoptedStyleSheets`、CodeMirror 走 `EditorView.cspNonce`、Vite dev 配 `html.cspNonce`。实测结论见 `docs/exec-plans/tech-debt-tracker.md`「Desktop 安全遗留」。
- 读类工具放开 workspace 边界后的「敏感路径 blocklist + 按需读审核」（见 `docs/exec-plans/tech-debt-tracker.md`）。

## 独立 Agent Host

- 远端 Provider 凭据和模型路由属于 Host，Desktop 只能选择发布的模型。远端任务的工具与文件访问发生于 Host；本机路径不得作为附件引用传给服务器。
- 手动运行固定监听回环；服务器安装后默认的 `ws://IP:4317/rpc` 是明文，要限制允许来源和网络访问范围，配置 TLS 或走 SSH 隧道，`pair` 检测到公网地址会提示。配对码一次使用、十分钟失效，输错 5 次作废；服务端只保存配对码和设备令牌的 hash；连别的服务拿到的令牌存在发起方自己的 `secrets.json`（`remote` 前缀）。设备撤销关闭连接，不取消已接纳任务。
- 每个 RPC、订阅发送、结果页和下载块都重新检查设备有效性。Origin 精确允许列表是浏览器入口约束，不能代替设备认证。协议版本和稳定 Host 身份在发送恢复令牌前核验。
- 数据归属使用 `{hostId, sessionId}`；远端数据不进入本机终端、Git Review 或本机路径操作。结果访问验证会话所有权，工作区结果先做普通文件与 realpath 边界检查，再保存不可变快照。下载使用用户显式位置且不自动覆盖。
- 上传偏移和完成 hash 落盘后才确认；任务引用前持久 pin，清理不删除已接纳任务的材料。待确认提交保留同一 submissionId，断线不是任务失败或取消的证据。
- 大响应使用连接内有界分页，不能无限累积慢客户端队列。管理命令仅通过受保护的本地 dataRoot 管理目录，未暴露网络管理权限。
- 远端会话历史缓存、待确认正文和附件路径会保留在本机应用数据中，以支持离线查看和查证；它们不是设备密钥。移除连接不等于删除 Host 上的会话或撤销服务器设备授权；撤销使用服务器管理命令。

### 浏览器客户端（apps/web）

- 配对得到的设备 token 存在该浏览器 `localStorage`（键 `actspace.web.hosts`），不加密；防护依赖同源隔离、CSP 与不渲染不可信 HTML（Markdown 不启用原始 HTML，链接只允许 https/http/mailto）。丢失设备时在服务器执行 `host revoke`；页面收到 4003 或 `REVOKED` 后清除本地 token 并回到连接页。
- Host 静态托管（`webRoot`）对每个请求 `realpath` 后校验仍在 `webRoot` 内，拒绝目录穿越和指向外部的符号链接；只允许 GET/HEAD。响应带 `Content-Security-Policy`（`default-src 'self'`，`connect-src` 只额外列出页面自身主机的 ws/wss，`frame-ancestors 'none'`）、`nosniff` 与 `Referrer-Policy: no-referrer`。
- WebSocket 的 Origin：`allowedOrigins` 接受 `"*"` 或精确的 http(s) 来源。种子默认 `"*"`，`host serve` 默认不变；凭证不走 cookie，来源检查不是唯一的门，访问靠一次性配对码和设备凭证。明文 http / ws 只在信任的网络使用，公网安全组只放行自己的 IP。
- Service Worker 只缓存导航页面与 `/assets/*`，从不缓存或拦截 `/rpc`。

操作说明与当前验收边界见 [Agent Host](design-docs/agent-plugin-runtime/agent-host-guide.md)。
