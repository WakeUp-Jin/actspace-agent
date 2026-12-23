# Agent 工具权限模型设计规范

> v2 权限事实源；基础 Runtime、once、Desktop 文件 Session Grant 与 `auto-review` 均已实现。
>
> 实施方式：直接切换，不保留旧 `trusted` / `yolo` 模式、旧 approval decision、旧 permission preset 或旧权限事件的兼容层。

## 1. 目标

权限模块统一回答四个问题：

1. 当前 Session 的基础文件范围是什么；
2. 一次具体工具调用应当自动执行、询问还是拒绝；
3. 用户的一次性批准或 Session 授权如何被精确使用；
4. 即使 UI、模型或策略出错，Host 是否仍在执行点强制真实边界。

[共享权限类型](../../../packages/util/shared/src/runtime-v2/permission.ts)定义三种模式。

| 模式 | 文件范围与审批 |
| --- | --- |
| `default` | 默认以工作区为范围，需要额外授权时检查可复用的授权或请求审批 |
| `auto-review` | 采用相同的文件范围，符合条件的审批交给自动审批服务，处理方式见文末 |
| `full-access` | 在 Host 权限上限内放宽文件范围，Bash 通过硬规则后可在工具沙箱外执行。删除、敏感资源和硬拒绝仍各按其策略处理 |

服务还会根据成员和连接的权限上限收紧模式。一次性命令可以指定的选项见第 17 节。

## 2. 非目标

第一轮不实现：

- project、跨 Session 或用户级持久 Grant；
- 任意 Bash pattern、动态 allowlist 或跨会话永久授权；
- Browser 与 Network Grant；
- 跨平台 sandbox 收敛；
- 不可信第三方插件沙箱；
- 任意 shell pipeline、redirection、expansion 的安全 AST 分类；
- 旧模式、旧审批协议和旧权限事件的数据或 API 兼容。

现有 macOS Bash sandbox 可以继续作为 executor enforcement，但本设计不把它写成跨平台能力已经完成。

## 3. 不变量

权限系统必须满足：

- `deny > ask > allow`，后层只能收窄前层；
- Host ceiling、敏感资源 hard deny 和工具 hard deny 不能被审批或 Grant 覆盖；
- `GlobalBoundaryDecision.pass` 是中性结果，不是最终 `allow`；
- Grant 只能满足已被规则判定为可复用的 `ask`；
- 常规准入先校验参数、提取资源、审批，再写派发检查点。操控电脑和远端「手」还可在执行体内针对具体动作审批。
- 审批后必须重新检查 mode、参数、资源、Grant、lease、Host ceiling 和 abort；
- Renderer 只展示请求并提交受限 decision，不创建、不恢复、不持久化 Grant；
- Permission 负责 admission，Host guard 或 sandbox 负责 enforcement；
- 未知、损坏、过期或无法验证的权限状态一律 fail-closed。

## 4. 模块所有权

权限引擎保持唯一；具体工具合同由各独立工具插件拥有。

| 模块 | 所有权 |
| --- | --- |
| `packages/util/shared` | `PermissionMode`、Grant 与跨进程权限 DTO |
| `packages/approval/approval` | `ApprovalBroker` 请求/响应端口，不保存状态 |
| `packages/core/tool-runtime` | `PermissionEngine`、边界评估、决策合并、Grant 匹配、审批和重检 |
| `packages/fs/tool-fs-read`、`filesystem-search`、`filesystem-write` | 各自的文件资源提取和独立 permission audience、Grant 建议 |
| `packages/shell/tool-shell` | Bash 资源提取和命令风险评估；不复用文件 Grant audience |
| `packages/document/tool-document` | `read_document` 的文件资源提取（工作区外路径要审批，附件不要）和独立 audience `actspace.document` / `document-read`；不复用文件读 Grant |
| `packages/session/session-journal` | 权限事件 strict codec |
| `packages/session/session-projection` | 当前 mode 与有效 Session Grant 投影 |
| `packages/core/runtime` | Session、Agent、Projection 与 Tool Environment 组装 |
| Host 协议与 Desktop main | 审批请求、决定、模式变更和撤销都是协议方法和事件，由服务处理；Desktop main 只把它们转成界面 IPC |
| Renderer | 请求展示与受限用户 decision |
| CLI `run` | 非交互审批。参数、默认拒绝与一次性评估的例外见第 17 节 |

```text
Tool Plugin PermissionContract
            |
            v
Tool Runtime PermissionEngine <--- Session Permission Projection
            |
      ApprovalBroker
       /          \
协议客户端       CLI adapter
            |
     Session Journal
```

## 5. 工具权限合同

[ToolPermissionContract](../../../packages/core/tool-runtime/src/permission/types.ts)是工具端权限合同。各步骤既可同步返回也可返回 Promise。

1. `extractResources` 提取待检查的文件或进程资源。
2. `evaluate` 给出允许、询问或拒绝。询问可带 `reusable`，表达该原因是否允许复用授权。
3. 可选的 `suggestGrants` 返回 `action`、`access`、`selector` 和 `label`。[Runtime](../../../packages/core/tool-runtime/src/prepared-execution.ts)在受信任的 `grantAudience`、会话授权能力和可复用原因都满足时构建建议。插件不能自行成为可信签发方。

`ResourceExtractionContext` 带着这次调用的取消信号 `signal`，准入和执行前复核两次取资源都有。合同取资源时要等别的东西（`pwsh` 等解释器探测结束），调用被取消就不再等，抛出代码为 `TOOL_ABORTED` 的 `ToolRuntimeError`，这次调用记成已取消；抛别的错会记成执行失败。

`ToolResource` 当前包含文件和进程。文件按真实路径、读写或删除操作和目标类型判定。进程记录命令摘要、工作目录与动态性，还可附带参数、授权前缀、工作区、隔离状态和脚本信息。类型细节与上面的权限合同在同一文件维护。

## 6. 决策模型

全局边界的 `pass` 表示可继续检查。工具的 `allow` 不能覆盖全局询问或拒绝。Runtime 合并两侧的原因，再决定是否可由已有授权满足。`supportedLifetimes` 属于最终审批请求，工具的 `ask` 只提供原因、风险和可选的 `reusable`。

合并矩阵：

| 全局边界 | 工具判断 | 匹配 Session Grant | 结果 |
| --- | --- | --- | --- |
| `deny` | 任意 | 任意 | `deny` |
| `pass` | `deny` | 任意 | `deny` |
| `ask` | `deny` | 任意 | `deny` |
| `ask` | `allow` | 否 | `ask` |
| `ask` | `ask` | 否 | 合并为一次 `ask` |
| `pass` | `ask` | 否 | `ask` |
| `ask` | `allow` | 是 | `allow` |
| `pass` | `ask` | 是 | `allow` |
| `pass` | `allow` | 不需要 | `allow` |

当多个原因同时要求审批时，Runtime 生成一个请求。只有所有原因都支持 Session lifetime，UI 才能显示“本次会话允许”。

## 7. 工具默认策略

| 工具动作 | workspace 内 | workspace 外且为 `default` | `full-access` | Session Grant |
| --- | --- | --- | --- | --- |
| 文件读取 | `allow` | scope `ask` | 非敏感资源 `allow` | 支持 |
| 文件写入/编辑 | `allow` | scope `ask` | 非敏感资源 `allow` | 支持 |
| 文件删除 | `ask once` | scope + delete `ask once` | `ask once` | 不支持 |
| Bash | 按工具风险和既有前缀判断 | 不提供外部目录 Grant | 通过硬规则后允许 | 仅支持限定前缀 |

敏感分类和 hard deny 始终优先于该表。

[Agent 工厂](../../../packages/core/runtime/src/harness/agent-factory-plugin.ts)组合可读范围。以下例外只免读操作的工作区范围审批。

- [会话转录](../agent-runtime/agent-session-transcript.md)按归属检查，名册 Agent 访问其他归属仍走常规审批。Bash 和 PowerShell 的后台日志按规定的会话目录、解释器和日志文件名识别，不沿用转录的归属检查。
- `HostReadableFiles` 可登记文件和目录，包括 Harness 仓库、内置插件源码和类型目录。借出的「手」在出借端只认该端的可读登记。
- 外部引擎登记的记录允许当前会话、同 Space 的会话或派发它的父会话读取。另可读取所属子智能体树中可核对的外部记录。

这些例外不自动覆盖 Journal、父目录、写入和删除。

Host 在 `actspace.host-writable-roots` 登记工作区外的可写目录。文件工具按真实路径和访问类型查询，写入和删除 `.git` 仍然硬拒绝。

- 脚本临时目录按会话授权，仅当前会话的 `tmp/scripts/<sessionId>/` 及其内部真实路径可免范围审批读写，删除仍询问。`agent_fork` 委派共用父目录，普通委派独立。见[脚本执行](../tool-system/agent-script-execution.md)。
- `plugin-manager` 用 `HostWritableRoots.add(worktree, { sessionId, allowDelete: true, pluginRepo: repo })` 登记一次改动。文件工具按原规则可读写、删除该 worktree 的文件。`pluginRepo` 只供 Bash 使用，不向文件工具开放仓库写入。
- Bash 用当前会话编号查 `pluginEdits(sessionId)`。登记的仓库和 worktree 可以作为工作目录，命令仍走原有审批。授权前缀限定在对应的真实根目录。执行前重新核对登记，别的会话不能借用。
- 评估期间保留登记。上线、拒绝、放弃时 `remove(worktree)`，终止带有该授权的命令。最后一个登记撤销后，该会话不能再以插件仓库为工作目录。

## 8. 文件 canonicalization

现有目标按以下顺序解析：

```text
用户路径
-> 相对 workspace 解析
-> 绝对路径规范化
-> realpath
-> 目标类型检查
-> 敏感分类与 scope 判断
```

尚不存在的写入目标：

```text
用户路径
-> 相对 workspace 解析
-> 找到最近的已存在祖先
-> realpath(祖先)
-> 拼接剩余的规范化路径段
-> 敏感分类与 scope 判断
```

约束：

- 写入和删除拒绝最终目标为符号链接；
- 读取可以跟随符号链接，但权限匹配使用最终 canonical path；
- subtree 使用路径段关系判断，不使用字符串前缀；
- 原子写入临时文件必须位于已经验证的目标父目录；
- 审批后、真实 syscall 前重新解析父目录与目标；
- 准入复验重新提取的资源与原资源不一致时返回 `RESOURCE_SCOPE_CHANGED`。链接变化也可能在解析或实际访问时被拒绝。
- socket、FIFO、设备文件和其他非普通文件不进入普通文件授权模型。

第一版不宣称完全消除所有文件系统 TOCTOU。Host guard 必须尽量靠近 syscall；需要更强保证时再独立设计目录句柄和 no-follow 执行器。

## 9. 敏感资源

[classifyFileResource](../../../packages/core/tool-runtime/src/permission/file-resource.ts) 按规范路径和文件名分类。该分类器不扫描正文，不能识别所有凭据。

- `protected` 直接拒绝，如文件工具改动 Git 元数据、访问匹配的私钥或系统凭据库。提高权限模式不会绕过硬拒绝。
- `once-only` 需要逐次批准，不能签发会话授权。典型例子包括 `.env`（排除 `.env.example`）、`.npmrc`、`.aws/credentials` 和读取 `.git/config`。
- `normal` 仍需检查范围和工具策略。路径能否安全解析、是否普通文件以及 Host 能力是另外的检查。

## 10. OnceApproval

`once` 只允许消费当前已准备的调用。字段由[工具权限类型](../../../packages/core/tool-runtime/src/permission/types.ts)中的 `OnceApproval` 定义。

授权仅对当前绑定的参数、资源、定义与租约有效，仍须复验 Host 上限和取消状态。模式收紧会使已放行的调用失效，等待中的切换见第 12 节。Journal 记录决定，不保存可重放的 OnceApproval。

## 11. SessionGrant

可复用授权的[共享类型](../../../packages/util/shared/src/runtime-v2/permission.ts)包括文件读写和命令执行。签发事件绑定会话、Agent、授权域、操作、选择器和来源。撤销另写事件，按当前投影判断有效性。

| 操作 | 选择器 | 匹配条件 |
| --- | --- | --- |
| `file.read`、`file.write` | `exact` 或 `subtree` | 真实路径相同，或目标属于指定目录树。读写分开，删除不复用 |
| `process.execute` | `command_prefix` | 匹配受信任的命令前缀和工作区根。要求工作目录在范围内，资源非动态，且 `noSandbox === false` |

[匹配器](../../../packages/core/tool-runtime/src/permission/grants.ts)逐项检查资源、授权归属、策略版本和有效期。

- `action` 与 `access` 必须一致。
- 单文件可同时建议 `exact` 和 `subtree`，默认选择 `exact`。
- 只有用户明确选择目录时才能签发 `subtree`；
- 不得自动扩大到父目录、Home、Documents 或共同祖先；
- 多资源调用必须全部被覆盖；
- 只有相同 `pluginId`、`permissionDomain`、`policyVersion` 组成的可信授权域才能共享。默认登记见[运行时启动](../../../packages/core/runtime/src/startup/boot.ts)。
- `read_file` 属于文件读取域。`grep` 和 `glob` 同属搜索域，两者可在覆盖范围内复用。文件读取域和搜索域互不通用。
- `write_file` 与 `edit_file` 可共享相同范围的文件写入授权。`read_document` 使用独立的文档读取域，避免把本机读取权限扩大到外部文档处理。
- Bash 只消费自身授权域的受限命令前缀。第三方插件不能凭相同路径借用上述授权。
- 授权随所属会话恢复。普通会话不能跨会话或 Agent 复用。[内置子智能体和 `agent_fork` 委派](../../../packages/core/runtime/src/harness/agent-factory-plugin.ts)可按父会话的主 Agent 身份只读复用父会话当前有效的授权，前提是 Host 开启这项能力且父会话仍打开。这不适用于 `sessions.fork` 的普通分叉。内置子智能体可使用自动审批，但没有人工审批通道，不能签发新授权。仍需批准时返回 `APPROVAL_REQUIRED`。外部引擎可按适配器提供单次同意或拒绝，见[子智能体运行规则](../collaboration/agent-subagent-runtime.md)。
- 授权兼容性由 `policyVersion` 控制，未绑定工具的 `definitionDigest`。

服务以 `host` 身份启动且有审批端口时，默认启用会话授权。桌面端可以展示、选择和撤销授权。一次性 `run` 不签发或复用这些授权。

## 12. PermissionMode 生命周期

模式属于 Session，并通过 `permission/mode-set` 持久化：

- 服务从配置读取默认权限模式，未指定时取 `default`。新会话还受调用入口和成员策略约束。
- Host 受理用户的模式变更。内置子会话激活时，管理器还可从父会话同步模式并写入 `permission/mode-set`。
- Agent、工具和 Renderer 不能直接写 mode event；
- Session 恢复时重建最后一个有效 mode；
- `default -> full-access` 使通过 hard guard 的 Bash 自动执行；等待中的请求撤销后由 Runtime 重新评估，不伪造用户 once 批准；
- 服务端 `updateSessionPermissionMode` 从 `full-access` 切到 `default` 时还会撤销工作区外的文件授权，跳过命令前缀。CLI 显式覆盖模式直接写模式事件，不经过上述撤销流程。
- checkpoint 后及执行体调用前再次检查模式：只有模式变严（`full-access > auto-review > default`）才让已放行的调用失效（`PERMISSION_STATE_CHANGED`）；变宽时照常执行，比如审批托盘「完全权限」先 once 允许、再把会话切到完全权限。已开始执行的命令不因模式切换被追溯取消；
- 普通审批等待期间，模式通知由 Session projection 接入 Tool Runtime，订阅仅存活于审批等待；旧请求按 requestId 取消并记录 `deny/aborted`（reason 为 `permission-mode-changed`）。已返回的拒绝或过期优先。成员审批有独立的等待逻辑，不能套用这条取消规则。
- CLI resume 只有在用户显式传入 `--permission-mode` 时才覆盖已恢复模式。

## 13. 审批协议

[ApprovalRequest 与 ApprovalDecision](../../../packages/util/shared/src/runtime-v2/permission.ts)定义客户端和 Runtime 共用的请求与答复。请求携带会话、运行、调用与插件身份、脱敏后的资源和原因、可用期限、授权建议以及时间信息。远程来源和专用预览按调用场景附加。

请求固定三小时过期（`approvalTimeoutMs` 可覆盖）；过期按拒绝处理，返回给模型的结果明确说明用户未响应，要求不要换命令重试。无法安全保存的请求使用空 suggestion，并把 lifetime 固定为 `once`。

允许的答复有单次批准 `once`、选取已有建议的 `session` 和拒绝 `deny`。只有请求提供建议时才能选择会话范围。Renderer 返回 Runtime 生成的 `suggestionId`，不能提交自定义路径、动作或命令。删除、仅限单次的敏感资源和无法完整覆盖的调用不签发会话授权。迟到、重复、过期或不匹配的答复都不得放行。

审批 UI 和权限事件使用有界、脱敏的资源摘要，不能写入 Cookie、Authorization、凭据或不受控长参数。Bash 的普通 `tool/call` 仍可能带命令参数。排查存储和日志时还需单独检查工具事件。

## 14. 完整执行顺序

常规路径见 [PreparedExecution](../../../packages/core/tool-runtime/src/prepared-execution.ts)。任何阶段出现硬拒绝、取消或检查失败，均可能提前结束。

1. 取得注册和激活租约，准备并验证参数。运行 `tools/pre-execute` 后重新校验修订参数，提取规范资源。
2. 检查 Host 能力和全局范围，执行工具策略。先按资源匹配有效文件授权或允许复用的命令前缀，再合并判断。拒绝时可直接写 `permission/scope-denied`。
3. 剩余 `ask` 在 `auto-review` 且非强制人工时先尝试自动审查。仍需批准则请求 ApprovalBroker。没有相应通道就拒绝。批准后复验上下文，消费一次性许可。
4. 复用进程授权时先记录 `permission/grant-used`，再记录派发并等待持久化检查点。检查点失败返回 `CHECKPOINT_FAILED`，不进入执行体。
5. 再验工具范围、命令前缀和模式。执行时仍受 Host 和沙箱约束。操控电脑或远端「手」可在此阶段为实际动作另行请求批准。
6. 规范化结果，按顺序提交 `tool/result`。完整生命周期和异常分支见[工具执行流程](../agent-plugin-runtime/agent-spec-tool-runtime-abi.md)。

## 15. Journal 事件

权限事件在相应步骤发生时写入。事件字段以 [core-events.ts](../../../packages/util/shared/src/runtime-v2/core-events.ts) 为准。

| 时机 | 事件与约束 |
| --- | --- |
| 设置模式 | `permission/mode-set` 提供恢复依据 |
| 硬拒绝 | `permission/scope-denied` 无需先询问 |
| 人工审批 | `permission/asked` 后用同一 `requestId` 写 `permission/decided`，每个请求最多一个终态决定 |
| 自动允许远端「手」 | 可单独记录带 `hand` 信息的 `permission/decided`，无需人工请求事件 |
| 签发会话授权 | `permission/grant-added` 对应会话级决定，`once` 和 `deny` 不签发 |
| 复用命令前缀 | `permission/grant-used` 含授权、调用和命令摘要。普通文件授权命中不产生这条进程事件 |
| 撤销 | `permission/grant-revoked` 作用于有效授权，编号不得复用 |

会话投影从 Journal 的新增和撤销事件重建结构可解析且未撤销的授权。实际使用时再核对有效期、Agent、授权域和策略版本。不合格的记录不能用于放行。

## 16. Bash 边界

1. [硬规则](../../../packages/shell/tool-shell/src/command-rules.ts)先检查命令。管道按简单命令逐段处理，重定向和内联脚本另有边界，见[脚本执行](../tool-system/agent-script-execution.md)。
2. `default` 和 `auto-review` 按执行端沙箱探测结果决定隔离方式。无兼容后端或显式请求出沙箱时，需逐次批准，不提供前缀授权。`full-access` 不启用工具沙箱，仍受 Host 上限与硬拒绝约束。
3. 只有[前缀分析](../../../packages/shell/tool-shell/src/command-prefix.ts)认可的静态命令才可建议 `command_prefix`。匹配按规范化的参数和真实工作目录进行，不能仅凭命令字符串开头相同放行。批准命令不会授予文件工具额外的目录权限。
4. 执行端必须遵守审批时选定的隔离条件。准备沙箱失败时停止执行，不自动改为沙箱外运行。见[沙箱设计](agent-沙箱设计.md)第 9 节。

## 17. Host 行为

### Desktop

- 支持 `default/auto-review/full-access`（`auto-review` 见文末「自动审批与查询会话授权」）；
- 支持 `once/session/deny`，main 校验 typed IPC，Renderer 不接触 Journal writer；
- exact 默认可见，subtree 只有在用户展开目录范围选择后可选；
- 当前 Session Grant 可查看并按 `grantId` 撤销。

### Web

Web 的 `ApprovalCard.tsx` 仅针对命令前缀提供会话授权选项，文件范围选择以桌面端为准。

### 操控电脑的本机应用审批

`computer_use` 在真实执行阶段由 Host 解析并核实应用身份，使用 Tool Runtime 当前调用的权限模式、审批等待、取消与记录机制。多窗口选择和跨会话授权都需要发起任务的本机桌面明确回答。通用的 `approvals.decide` 不能代答。审批事件记录本次决定，长期应用授权由本机 Host 单独保存，不生成文件或命令的 Session Grant。具体规则见[授权与模式](../tool-system/agent-computer-use.md#授权与模式)。

### 一次性 CLI 与常驻服务

- `run` 的 `--permission-mode` 只接受 `default` 或 `full-access`。恢复已有会话时，没有显式传入该参数就沿用恢复的模式。
- [CLI 审批适配](../../../apps/cli/src/runtime-v2/approval.ts)没有交互界面。默认拒绝需要人工审批的请求，运行结果报告 `APPROVAL_REQUIRED`。不会签发或消费会话授权。
- 一次性评估使用的 `--approve-all` 逐次返回 `once`。[参数解析](../../../apps/cli/src/args.ts)要求同时指定 `--sandbox-inherited`，只验证参数组合，无法证明实际运行在隔离容器内。
- [常驻 Host](../../../apps/cli/src/runtime-v2/host.ts)另接服务审批端口，支持已启用的会话授权和用户设备答复。不能从安装包使用同一 CLI 入口推断审批能力。

## 18. 直接切换规则

本设计不包含兼容层：

- 删除 `trusted`、`yolo` 及其自动批准分支；
- 删除旧 `allow | deny` approval decision；
- 删除 Desktop `allow_similar` 到普通 allow 的归一化；
- 删除旧 `approval/asked`、`approval/decided`、`approval/policy`、`permission/preset` 的当前 codec 和生产写入；
- 不双写新旧事件；
- 不为旧权限记录提供迁移脚本或 alias；
- 含旧 required 权限事件的历史 Session 可以降级为 browse-only，不允许按旧语义恢复执行。

这是一条有意的一次性切换边界。执行计划必须在发布说明和人工验收中明确历史 Session 的影响。

## 19. 验收标准

自动化至少覆盖：

- 完整决策矩阵；
- default/full-access scope；
- existing/missing/symlink/非普通文件 canonicalization；
- protected、once-only、normal 分类；
- once 防重放、超时、迟到 decision、abort 和 lease 失效；
- 审批后路径、mode、Host ceiling 变化；
- Journal strict codec、mode 恢复和损坏 fail-closed；
- Main Agent 与 Subagent 隔离；
- 服务的单次、会话和拒绝决定，以及一次性命令的非交互拒绝和评估参数检查。
- `trusted/yolo` 和旧 approval 类型从源码、构建产物和 CLI 帮助中消失。

Session Grant 自动化另外覆盖 exact/subtree 路径段匹配、多资源全覆盖、Session/Agent/audience/policyVersion 隔离、过期、撤销 tombstone、suggestionId 校验以及 Desktop/CLI Host capability 差异。

人工验收至少覆盖：

- Desktop 三种 mode 的真实文件访问；
- once、mode 恢复和敏感资源；
- hard deny 不出现强制执行入口；
- `run` 遇到需人工审批的请求时返回 `APPROVAL_REQUIRED`，常驻服务能接收获准设备的答复。
- Electron reload、Session 切换和 mode 降级时无陈旧审批继续执行；
- Session exact/subtree、撤销、重启恢复和三态主题。

自动化通过不代表跨平台 sandbox、真实 Browser、签名安装包或 Windows/Linux enforcement 已验收。

## 20. 排除方案

- 用 Permission Preset 组合 mode 与 approval policy；
- `full-access` 自动批准所有工具；
- 工具权限函数覆盖全局边界；
- Renderer 直接创建或持久化 Grant；
- 任意 glob 字符串作为文件 Grant；
- approval 改变整个 Session 的 standing mode；
- 允许子智能体自行签发、扩大或永久复制父会话授权。
- 仅凭首词相同就授权 Bash，跳过对命令、沙箱和授权范围的检查；
- Permission 替代 OS sandbox；
- 为旧 permission API、事件或模式保留兼容 alias。


## 自动审批与查询会话授权

`auto-review` 沿用默认文件范围和硬拒绝规则。[执行安全](README.md)中的 `approval.auto-review` 服务对符合条件的请求发起一次无工具判断。Runtime 在 30 秒内得到明确允许后，仍复验模式、资源和取消状态。未允许、插件缺失、格式错误、超限或超时都进入普通审批路径。没有人工通道时返回 `APPROVAL_REQUIRED`。自动批准只对本次有效。

桌面入口在「设置 › 模型 › 用途 › 自动审批」。Host 的 `auto-review` 路由先按 `autoReview` 绑定解析，未命中回退到 `defaultChat`，不按当前轮临时选模。

- 固定提示在 `packages/approval/auto-review/src/prompt.ts`。上下文取用户和助手的消息文本、近期 24 条调用或状态、当前动作、资源、工作区及执行限制。普通工具结果正文和推理不发送。普通调用参数可能原样提供，操控电脑的文本字段遮盖，远端「手」使用出借端预览。
- 用户和助手消息序列化合计上限 64,000 字符，总输入上限 96,000 字符。超限放弃自动判断。
- 判断期间只允许本次审查自身的 `llm/auxiliary-start` 和 `llm/auxiliary-end`。出现其他并发事实，丢弃判断。

`tool/result` 的 `approvalMode`（`auto`、`manual` 或 `session`）与可选 `approvalReason` 表示实际审批路径。自动审查后经人工允许记 `manual`。旧事件可缺字段，不能据此重建授权。

查询名单与限制以 [shell-tools README](../../../packages/shell/tool-shell/README.md) 为准。git -C 与明确查询目标做 realpath 工作区校验；未知选项、外部目标、敏感文件、跟随链接参数、复合命令不提供新会话建议。目录型查询的深层内容与项目脚本不构成文件系统隔离，本次不增强 sandbox。

参考：Codex guardian 的 action/context 分离、Claude Code 2.1.302 本地制品对原始用户消息与普通工具输出的区别处理，以及 DSH 外部参考快照的 experimental/auto-review 接入位置；只借鉴职责与上下文取舍，不复制外部执行权限设置。
