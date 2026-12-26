# Harness evaluation

用 Harbor 对比当前 Harness 与候选。提供 `harness.evaluation`：`evaluate(request, signal)`、`checkEnvironment()`（返回本机 Docker、Modal、Daytona 三种环境的状态）、`installHarbor({ proxyUrl? })`（后台安装应用自己的 Harbor，立刻返回）、`connectProvider(input)`（验证并保存登录信息）、`disconnectProvider(provider)`、`adoptBaseline({ editName, version })`。请求、结果与模型连接类型复用 `@actspace/shared`，设置由 `@actspace/harness-repo` 读取。

## 运行

Host 中的环境检查和试跑都通过 `harness.evolution` 读取已提交的评估设置。

- 本地 Docker 服务端为 arm64 / aarch64 时，按题目的原始 Dockerfile 原生构建环境。首次较慢，之后复用 Docker 构建缓存。x64 Docker 保留预构建镜像路径。
- 有 HTTP 代理时，自动为构建注入容器可达的代理；在本次结果目录建立临时 `DOCKER_CONFIG`，保留原配置的认证、context 与插件路径，确认 buildx / compose 可用，评估结束后删除。原 Docker 配置不变；无代理时不创建。Windows 用目录联接读取已有 Docker 上下文，清理只移除临时目录中的联接。
- 三种环境（本机 Docker、Modal、Daytona）都用应用自己装的 Harbor（见下文「Harbor 的安装」），不查用户机器上的 Python、`harbor` 和 `uv`，也不查 `PATH`。本机还需要 Docker，云端不检查 Docker，但要求选中的那一家已连接。`evaluation.place` 取 `local`、`modal`、`daytona`，一次只用选中的那一家，不自动切换。
- 从 `actspace.host.session` 读取数据目录。请求有 `agentId` 时，从 `space.roster` 取模型和连接编号，交给 `actspace.host.model-connection` 查询。未设模型时用应用默认模型。指定的模型或连接不可用时返回「未评估」。
- 默认公开题为 `terminal-bench-sample@2.0`，每题 2 次。自建题放在 `harness/evolution/tasks/agents/<agentId>/<题名>/`，每题有自己的 `task.toml`。指定 Agent 时保留设置里的外部题集目录，`tasks/` 内只追加当前 Agent 的题。没有 `agentId` 时只跑公开题。Host 插件修改直接返回「评估不到」。
- 外部目录解析后指向 `tasks/` 或其子目录时会被忽略。自建题目录、题集下的题目目录和 `task.toml` 不使用符号链接，遇到链接会返回「未评估」。
- `actspace_agent.py` 只负责安装 Node / rg / CLI、执行固定版本、回报 token。容器使用任务本身的工作目录和 `--sandbox-inherited --approve-all --permission-mode full-access`。`ask` 逐次自动批准，仅用于用完即弃的外层沙箱；普通 CLI 默认立即拒绝审批并退出 4。外来产物先通过 CLI 的 `--foreign-artifacts` 重新定位，再做正常的 `validateCandidate`；不绕过产物文件或目标共享模块的完整性校验。
- 连接和 Key 只放子进程环境，不写任务配置。Harbor 使用 HTTP 代理；本机的回环代理在 Docker 容器中改为 `host.docker.internal`。云端容器（Modal、Daytona 一样）不继承本机回环代理，宿主仍可用它下载题集。若模型连接单独指定了回环代理，云端评估会停止并提示更换地址。模型的输入 token 统计包含缓存命中。

### 模型连接

连接编号用于 Host 查询和基线匹配。编号里的冒号、点、空格和中文都会保留。Harbor 进程按版本接收两组变量，前缀为 `ACTSPACE_EVAL_CURRENT_` 和 `ACTSPACE_EVAL_CANDIDATE_`。本机 Docker、云端（Modal、Daytona）、单题重试和本机回放都用这套约定。适配器按任务的 `variant` 只向容器转发对应版本的连接，固定设置 `LLM_PROVIDER=actspace_eval`。

| Harbor 变量后缀 | 容器变量 |
| --- | --- |
| `API` | `LLM_API` |
| `BASE_URL` | `ACTSPACE_EVAL_BASE_URL` |
| `API_KEY` | `ACTSPACE_EVAL_API_KEY` |
| `AUTH_SCHEME`（可选） | `LLM_AUTH_SCHEME` |
| `PROXY_URL`（可选） | `LLM_PROXY_URL` |

评估按同一模型对比两版。回放优先使用原会话模型，重新设置两组变量，包括清除已不用的鉴权方式和代理。模型协议支持 OpenAI Completions / Responses 和 Anthropic，鉴权方式沿用桌面连接的 `x-api-key` 或 `bearer`。

主进程在写日志和报告前隐藏模型密钥。Harbor 自写的文件可能短暂含原文。本机和云端评估结束前会递归清理本次任务目录，包括回放、重试、报错、取消和超时产生的文件。清理失败时不保留本次输出。

### 云端准备

在设置的「自进化」页先安装 Harbor，再选一家云端（Modal 或 Daytona）点「连接」：用填写的 Key 在应用自己的 Harbor 环境里向对方验证，通过才保存。Harbor 没装好时连接返回「先安装 Harbor。」。

- 登录信息存在 Host 的密钥文件里（`secrets.json`，和模型密钥同一种存法），评估插件经 `actspace.host.evaluation-credentials` 端口读写；明文不出 Host 进程，界面只拿到遮盖后的写法。没有这个端口时，云端显示为没连接。
- 只认应用里保存的这一份。环境变量里的 `MODAL_TOKEN_ID`、`DAYTONA_API_KEY` 等和 `~/.modal.toml` 都不算已连接；评估开始前会先从环境里删掉这些变量，再写入选中那一家的。日志和任务目录会清理 Token、Secret 和 API Key 的值（Daytona 的 API 地址不是密钥，不清理）。
- Daytona 的 SDK 限定在 2.0 以下（`daytona<2`，写在 `harbor/requirements.in` 里）：Harbor 0.20.0 和 SDK 2.x 不兼容，导入会失败；Harbor 升级后要重新确认。

### Harbor 的安装

`harbor-install.ts`。评估、环境检查和验证 Key 都用这一份，应用不碰用户自己装的 Harbor（例如 `uv tool` 里的）。

- 依赖清单在 `harbor/`：`requirements.in` 写钉死的 Harbor 0.20.0 和 Modal、Daytona 组件，`requirements.lock` 是带哈希、适用所有平台的 Python 3.12 清单。改了 `requirements.in` 后运行 `pnpm --filter @actspace/harness-evaluation harbor:lock` 重新生成。
- `uv` 随应用带：环境变量 `ACTSPACE_UV_PATH`（桌面主进程传给 Host）指到哪就用哪，文件不在就是没有；没传时才找仓库 `dist/evaluation/uv/<平台>-<架构>/uv`（Windows 是 `uv.exe`）。发布版在应用里 `evaluation/bin/uv`。从不查 `PATH`。远程 Host 没有 `uv`，状态显示 `unavailable`。
- 装在 `<主目录>/runtime/harbor/<清单摘要>/`，摘要是 `requirements.lock` 内容 sha256 的前 16 位；uv 下载的 Python 放 `runtime/harbor/python/`。装好后写 `actspace-ready.json`（`digest`、`harborVersion`、`installedAt`），有它且摘要对得上才算 `installed`。清单变了而旧目录还在是 `outdated`，重新安装后旧目录被删，`python/` 留下。
- 安装在后台跑（Host 请求最长 30 秒，装不完），界面隔几秒调 `checkEnvironment` 看进度。步骤是 `uv venv --python 3.12 --managed-python`、`uv pip install --require-hashes -r requirements.lock`、在环境里导入三个包并读出版本号，整个最长 15 分钟，失败时删掉半成品目录。失败的原因（输出最后一行，去掉代理地址，最长 300 字符）记在内存里，Host 重启后清空。
- 代理地址（`proxyUrl`）只在这次安装里用，写进子进程的 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY` 和小写形式，不保存；不填时继承 Host 的环境。
- 评估中或正在安装时再装、连接、断开都返回 busy；评估开始时 Harbor 正在安装则「未评估」。

云端需要 Linux x64 能用的命令行包：发布版是两种架构共用的那一份，开发版是 `linux-x64/actspace-agent.tar.gz`。缺包时，Linux 开发版调用仓库打包脚本生成。无法生成时，环境检查在 Harbor 一项说明缺少什么（没装 Harbor 时也写在这一项里）。其他系统需提前准备好 Linux 包，见下文「打包与验证」。

## 结果与基线

目录中的修改名使用登记后的仓库键，包含 Agent 标签。配置、日志、逐题结果、`report.json` 放在 `harness/evolution/eval/agents/<agentId>/<修改名>/<本次编号>/`。没有 `agentId` 时放在 `harness/evolution/eval/<修改名>/<本次编号>/`。Harbor 判分失败时也可能退出 0，因此逐题检查 `result.json` 的异常、奖励和次数。奖励 0 是正常成绩。

异常按 Harbor 源码（`src/harbor/trial/errors.py`、`agents/installed/base.py`、`environments/`、`verifier/verifier.py`、`models/trial/error_policy.py`）区分：

| 归类 | 异常与处理 |
|---|---|
| Agent，记 0 分 | `AgentTimeoutError`、运行阶段的 `NonZeroAgentExitCodeError`、`OutputTokenExceededError`、`ContextWindowExceededError`、`ContextLengthExceededError`、`OutputLengthExceededError`、`AgentSafetyRefusalError`、`ContentPolicyViolationError`、`UnsupportedModelParametersError`。不重试，逐题报告保留异常类型。 |
| 环境，单题重试一次 | `AgentSetupTimeoutError`、`EnvironmentStartTimeoutError`、`SandboxBuildFailedError`、`HealthcheckError`、`MemoryLimitExceededError` / `SandboxLikelyOutOfMemoryError`（整个环境的内存监测）、容器/Docker 异常、安装阶段的非零退出（含依赖 404）、`VerifierTimeoutError`、`AddTestsDirError`、`VerifierOutputParseError`、`DownloadVerifierDirError`、`RewardFileNotFoundError` / `RewardFileEmptyError`。 |
| 环境，单题重试一次 | 模型服务/网络/凭据不可用：`ApiError`、`ApiRateLimitError`、`ApiUsageLimitError`、`ApiInternalServerError`、`ApiOverloadedError`、`ApiConnectionClosedError`、`ApiResponseStalledError`、`UnknownApiError`、`ApiProviderResourceNotFoundError`、`AgentAuthenticationError`、`ModelNotFoundError`、`AgentVersionTooOldError`、`NetworkConnectionError`。 |
| 环境，单题重试一次 | 未识别异常、Harbor `RuntimeError`、无法读取逐题 `result.json`（本包标记 `ResultFileReadError`）。判分日志明确出现 QEMU 崩溃、架构错误或依赖下载 404 时标记 `VerifierEnvironmentError`，防止 Harbor 把环境失败写成零分。缺少逐题配置或整次结果无法读取时改为重试 Harbor 整次。 |

Harbor 运行期间检查每道题的 `agent/stderr.log`。出现 `HARNESS_SELECTION_INVALID` 或「外来产物重新定位失败」时立即停止本次评估，结果为「未评估」。已完成的题不参与比较，不写基线，不再重试或回放。Linux 命令行包与当前 Harness 不兼容时，在 Linux 上运行 `pnpm package:agent-cli --linux-portable` 重新打包，开发版产物目录为 `artifacts/agent-cli-managed/linux-{arm64,x64}/`。

CLI 会把模型连接错误统一包装成 `NonZeroAgentExitCodeError`。若 `agent/result.json` 的 `error.code` 明确为 `authentication`、`permission`、`quota`、`rate-limit`、`provider`、`proxy`、`network`、`timeout`、`malformed-stream`，仍归环境并重试；这是 `llm-service/src/failure.ts` 的连接错误分类。`context-overflow`、`invalid-request` 和未知非零退出保留为 Agent 零分，不根据模型文本或工具输出猜测。

单题重试保留题目的仓库、提交和路径，但把 Harbor 的统计来源设为 `adhoc`，避免 Harbor 0.20.0 未给独立任务建立原来源指标表的问题。

先看异常发生的阶段，再看类型；安装中的 `NonZeroAgentExitCodeError` 属于环境。环境异常重试后，两边在同一题上均有环境异常时剔除这题，报告的 `excludedTasks` 列出原因；只剩一边有环境异常则整次「未评估」。有效题少于原题数一半也「未评估」；正好一半仍可比较。剔除后重新汇总两边成绩，`N` 取有效题数。Agent 崩溃或超时始终计入成绩，不会被当作环境问题剔除。

Harbor 进程本身失败时重试整次一次，仍失败返回「未评估」。整次包含单题和整次重试最长 2 小时；取消停止 Harbor 并抛 `AbortError`。

候选均分下降超过 `1 / 题目数` 才算变差；相等、持平或进步都通过。token 和耗时不参与判定。

基线在 `harness/evolution/baselines/`，键包含 Harness 版本、数据集来源、评估模型及其协议、鉴权方式和连接地址、每题次数。每题校验和或题集变化时重跑当前版本。普通重试保留有效基线，只重跑候选。**调用方在候选批准并生效后调用 `adoptBaseline`**，按生效版本的 Harness id 找到对应目录，把候选结果提升为基线。没有成功评估结果时不做事。

## 打包与验证

开发版从仓库 `artifacts/agent-cli-managed/linux-{arm64,x64}/actspace-agent.tar.gz` 读取，每种架构一个目录。发布版只带一份，`evaluation/agent-cli-managed/actspace-agent.tar.gz`，两种架构共用。Python 适配器随本包的 `files` 发布，也复制到应用 `evaluation/`。

每种容器架构用哪个包由评估插件决定（`resources.ts` 的 `evaluationArchives`），写进任务配置里适配器的 `archives` 参数；适配器在容器里查到架构后按它取，没有这个架构的包就在安装依赖之前报「缺少 Linux <架构> 的命令行包」。找包时，目录下直接放着的那一份优先，没有再找 `linux-<架构>/`。共用的那一份优先，是因为 Windows 和 Linux 的发布包是压缩包，把新版本解压到旧版本的目录上时，旧版本按架构分目录的包还留在原处。

在 Linux 或 macOS 运行 `pnpm package:agent-cli --linux-portable` 会拒绝含本机二进制的生产依赖，再把同一份 JS 包输出给两种架构。macOS 还会拒绝声明了系统、CPU 或 libc 限制的依赖。CLI 包自身不带 Node，适配器按容器架构安装 Node。

正式发布流程在 Linux 生成两份包。macOS 本地更新和手动打包时，默认目录缺包就从当前源码在临时目录生成，打包退出时清理。指定 `ACTSPACE_EVALUATION_CLI_ROOT` 时只读该目录。桌面构建前检查两份包非空、内容相同且包含启动脚本和 CLI 入口，安装包只带一份。

`pnpm --filter @actspace/harness-evaluation test` 使用假 Harbor 进程和假 `uv`（`ACTSPACE_UV_PATH` 指向一个脚本）验证判定、基线、重试、超时、取消、安装和环境分支；真实运行另行验证 Docker、模型和题目。

## 会话回放

`evaluate` 收到 `replay` 会话 id 后，在原评估结束后，最多对三个会话分别运行一次 Harbor job。需要本机 Docker；云端评估（Modal、Daytona）、没有 Docker、带附件、没有独立首条用户文本或工作区不可用时，结果写明「未回放」。首条消息含结构化引用也跳过，避免丢失原始输入。

指令保留首条用户文本原文，工作区使用**当前文件**，不是历史快照。git 目录仅复制已跟踪的普通文件，其他目录复制全部普通文件；忽略符号链接，复制文件超过 200 MiB 时跳过并删除半成品。题目基础镜像为带 apt 的 `ubuntu:24.04`，不带项目运行环境的历史状态。

同一份用户全局文件供两版使用：`dataRoot/AGENTS.md`、`dataRoot/skills/` 进入容器数据目录；`~/.agents/AGENTS.md`、`~/.agents/skills/`、`~/.claude/skills/` 进入隔离的 `/installed-agent/home`，CLI 的 HOME 指向该目录。Skill 的符号链接会解引用复制。两版各自的选择文件负责应用其上下文修改。

每个会话独立 job，当前/候选各一次，`verifier.disable=true`，不要求奖励文件。优先按原会话的首个请求模型查连接；找不到或连接查询失败则使用评估默认模型，记录 `originalModel`、`model` 和 `modelFallback`。CLI 环境模式只认识当前配置的模型；配置型 Host 和桌面端能查可用模型目录。

轨迹去掉请求快照与流片段，按 `session-journal` 的纯 `foldTranscript` 折叠（`session-transcript` 保留兼容重导出），工具调用压成一行，每条轨迹限制 16000 字符并保留头尾。`llm.service` 的 utility 路由发一次无 sessionId 的辅助请求，使用已登记的 `prompt/replay-judge`，匿名甲乙并随机顺序，记录顺序和判定理由。判定失败显示未知，回放及判定均不改变原 Harbor 评估结论。回放时遇到同样的选择不兼容错误，停止当前运行并跳过后续会话。

回放结果在原报告的 `replay` 字段，以及 `replay/report.json`。每个 `replay/session-N/` 内有题目、`job.json`、`harbor.log`、`run/<trial>/agent/{trace.jsonl,final-response.md,result.json}` 和 `judge.json`；结果附两版原始轨迹与 trial 路径。`session.storage` 是可选 Host 服务，不进入 Harness 共享服务；缺失时明确跳过回放。
