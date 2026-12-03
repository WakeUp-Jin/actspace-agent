# Q8 会话回放：现有评估代码调查（只读）

路径前缀：评估包 `E` = `packages/harness-evolution/harness-evaluation`；共享契约 `S` = `packages/util/shared/src`。Harbor 源码来自本机 `~/.local/share/uv/tools/harbor/lib/python3.13/site-packages/harbor`（`H`，只读，未联网、未运行）。

## 1. 评估包结构、入口、任务配置、题目格式

**包结构**（单个包 `@actspace/harness-evaluation`，在 `E`）：`src/service.ts`（278 行，全部流程）、`results.ts`（读 Harbor 结果、比较）、`docker.ts`（本机/云端环境、代理临时 DOCKER_CONFIG）、`environment.ts`（检查 docker/python/harbor、模型连接转环境变量）、`process.ts`（`runCommand` 起子进程、日志脱敏、`abortable`）、`storage.ts`（基线、`writeJson`、`editDirectory`）、`resources.ts`（找 Linux CLI 包和适配器）、`plugin.ts`/`manifest.ts`/`types.ts`（插件接线）、`actspace_agent.py`（Harbor 适配器 98 行）。依赖只有 cordis-adapter、harness-control、harness-repo、shared（`E/package.json:40-45`）。

**代码入口**：`createHarnessEvaluation(options).evaluate(request, signal)`（`E/src/service.ts:36,52`）。调用链：`plugin-manager` 的 `PluginEdits.#evaluate`（`packages/harness-evolution/plugin-manager/src/edits.ts:688-700`）先 `checkEnvironment`，再 `evaluation.versions()` 写两份选择文件，再调 `service.evaluate({editName,current,candidate,hostPlugins}, signal)`；结果由 `#finishEvaluation`（edits.ts:~703）写进 `review.json`。

**evaluate 流程**（service.ts）：互斥 `active` 集合（55）→ 2 小时总超时（59-66）→ 建 `resultDir=<root>/<Date.now()>-<uuid8>`（71，写 `harbor.log`）→ `hostPlugins` 非空直接 `unsupported`（89）→ 读设置、检查 Docker/Python/Harbor（91-102）→ 云端未确认 key 则不评估（103）→ 取默认模型（105，没有则 `no-model`）→ `evaluationEnvironment` 生成容器环境变量+代理（111）→ `prepareDockerEvaluation`（113）→ 拼数据集（123-138）→ 基线键（139-152）→ 最多两轮：写 `attempt-N.json` 任务配置（157-188）、`harbor run -c`（190）、`readResults`、单题环境异常重试、`compareResults`、写基线/`candidate.json`/`report.json`（200-249）。

**任务配置怎么生成**：不用 task.toml 级配置，生成的是 Harbor 的 **job 配置 JSON**（service.ts:157-186）：`job_name`、`jobs_dir=resultDir`、`n_attempts`、`n_concurrent_trials:4`、`retry.max_retries:0`、`environment`（docker 或 daytona，`docker.ts:17-23`；arm64 Docker 加 `force_build:true`）、`verifier.env`（只放代理变量）、`agents`（同一个 `actspace_agent:ActSpaceAgent` 写两份，`kwargs.variant/archive_root/artifact_root/selection_file`，`model_name` 来自默认模型）、`datasets`。数据集来源：设置里的列表（registry 名字拆成 `{name,version}`；目录项 `{path}`，171-185）**加** 本机 `<dataRoot>/harness/evolution/tasks/` 下只要有一个子目录含 `task.toml` 就追加为 `{kind:"directory"}`（124-136，默认空目录，被动评估时自动 mkdir）。即「数据集 + 本机目录」混在同一个 Harbor job 里，按同一套得分比较。

**Harbor 题目目录格式**：本仓库代码里**没有**任何地方生成 task.toml / instruction.md / Dockerfile / tests（只在 `service.ts:130` 探测 `task.toml`、V2-02 §3 描述格式、`actspace_agent.py:71` 写运行时的 instruction）。格式以 Harbor 源码为准（`H/models/task/paths.py:13-31`）：`instruction.md`、`task.toml`、`environment/`（Dockerfile 或 docker-compose）、可选 `solution/`、`tests/test.sh`。`task.toml` 相关字段：`[environment] build_timeout_sec(默认600)/docker_image/workdir/cpus/memory_mb`（`H/models/task/config.py:416-460`）、`[agent] timeout_sec`（334-335，默认无限）、`[verifier] timeout_sec`（557）。适配器取容器工作目录用 `pwd`（actspace_agent.py:72），所以回放题 Dockerfile 的 `WORKDIR` 就是 CLI 的 `--workspace`。构建上下文是 `environment/` 目录，所以工作区副本要放进 `environment/` 里再 `COPY`。

**没有 tests/ 判分器时 Harbor 的行为**（源码，非仓库注释）：
- `Task.__init__`（`H/models/task/task.py:74-75`）默认调 `_validate_tests`，缺 `tests/test.sh` 抛 `FileNotFoundError`（136-141）。跳过的唯一办法是 **job 配置里 `verifier.disable: true`**（`H/models/trial/config.py:342`；`task.py:93,110`；`trial/single_step.py:89` 直接 return）。此时 `verifier_result` 为空。
- `verifier.disable` 是 **job 级**，不是题级。所以回放不能和 Harbor 评估的题放在同一个 job 里：要么单独起一个 job（`verifier.disable:true`），要么每道回放题放一个只写奖励的 `tests/test.sh`（占位）。
- 仓库现有 `readResults`（`E/src/results.ts:92-110`）对缺 `verifier_result.rewards.reward` 的 trial 直接 `throw "缺少有效奖励"`，且 `compareResults` 要求两边题集合一致（`results.ts:117-118`，否则 `BaselineMismatchError`），回放题混进同一个 job 会污染平均分和基线。结论：回放用**独立 job + 独立读取函数**，不走 `readResults`。
- README 没有对无判分器的说明（`E/README.md` 全文无此内容），仓库注释也没有；这是新情形。

**适配器已有的可用点**（`actspace_agent.py`）：`run()` 把 `instruction` 写到 `/installed-agent/instruction.md`，`--out /logs/agent --json`（78-83）；`--data-dir /installed-agent/data`（77），所以复制全局规则/Skill 的目标就是 `/installed-agent/data/AGENTS.md` 和 `/installed-agent/data/skills/`（见 `S/home-layout.ts:15-16` `rules:"AGENTS.md"`、`skills:"skills"`；技能发现读 `homePath(dataRoot,"skills")`，`packages/skill/skill/src/discovery.ts:27`；规则读 `homePath(dataRoot,"rules")`，`packages/context/prompt/src/host-context.ts:85`）。`install()` 已有 `upload_dir(artifact_root→data/harness/artifacts)`（57），仿照加两个可选 kwargs（`rules_file`、`skills_dir`）+ 两次 `upload_*` 即可。安装依赖 `apt-get`（47-51），所以回放镜像必须是 Debian/Ubuntu 系（带 apt、有网络/代理）；仓库里**没有**"评估镜像"这个现成名字（没找到定义），要新定一个基础镜像（例如 `ubuntu:24.04`）。

## 2. 评估报告结构和回放结果放哪

`S/harness-evaluation.ts`（注意：行号与你给的 47-86 对应）：
- `EvaluationReport`（47-76）：`schemaVersion:1, generatedAt, datasets, model, place, trialsPerTask, taskCount, taskWeight, current, candidate, delta, tasks[], excludedTasks?, currentFromBaseline, resultDir`。
- `EvaluationOutcome`（86-91）四种：`passed|worse`（带 `report`）、`not-evaluated`（`reason,message,logPath?`）、`unsupported`（`message`）。
- 校验 `evaluationOutcomeProblem`（`S/harness-evaluation.ts:~138-200`）只检查已知字段，未知字段会放行，但 `plugin-manager` 在 `edits.ts:697` 调它，所以新增字段要同步校验。
- 落盘：`report.json` 内容就是整个 `outcome`（`service.ts:248`，失败路径 267）；`candidate.json`、基线是另一回事。`resultDir = <dataRoot>/harness/evolution/eval/<修改名>/<ts>-<uuid8>/`（`storage.ts:22-25` `editDirectory` + service.ts:71；`home-layout.ts:43` `harnessEvolutionEval`）。审阅内容：`writeReview(... review.evaluation = outcome)`（edits.ts:~708）。`worse` 不存进审阅内容，而是转 `renderWorseNotice` 通知工程师（edits.ts:~700, `passive.ts:43`）。

**回放结果放哪最自然**：不要放进 `EvaluationReport`（它只在 passed/worse 里存在，且和 `compareResults` 的签名 `Omit<EvaluationReport,...>` 绑在一起）。回放独立于 Harbor 是否评估成功（Harbor `not-evaluated`/`unsupported` 时回放也可能跑过），建议在 **outcome 层**加一个可选 `replay?: EvaluationReplay`（四种状态都带）：`{ status:"ran"|"skipped", reason?, sessions:[{ sessionId, title?, verdict:"improved"|"worse"|"same"|"unknown", reason, modelUsed, modelFallback?, workspaceNote, trialDirs:{current,candidate}, tracePaths }] }`。文件上建议 `<resultDir>/replay/`（题目、两版 `agent/` 产物副本、`judge.json`），并把整个 `replay` 一起写进 `report.json`（`report.json` 目前就是 outcome，天然兼容）。校验函数里补 `replay` 的可选校验。

## 3. 从会话 id 取信息

存储：`session.storage`（`inspect(sessionId)` 返回 `{header, events}`，`packages/session/session-storage/src/index.ts:93`；`listSessionIds` 98）。`session-transcript` 插件已有三个 `serviceView` 可抄（`packages/session/session-transcript/src/plugin.ts:25-27`：`ACTSPACE_SERVICE_IDS.sessionRuntime/sessionStorage/hostSession`）；`harness-engineer` 的 `sessionsSource`（`harness-engineer/src/sources.ts:56-79`）用 `session.runtime` 列会话并生成 `sessions-inventory.jsonl`（含 id、工作区、transcriptPath）。

- **用户第一条消息原文**：`events` 里第一个 `type==="user/message"` 且 `event.surface?.kind==="append"`，用 `surfaceNode(event)`（`S/runtime-v2/session-events.ts:81`）取 `node.kind==="user"` 的 `content`；事件数据形状是 `{messageId, agentRunId, content: RuntimeJsonValue}`（`S/runtime-v2/core-events.ts:23`）。`content` 可以是字符串或 parts 数组；现有 `contentText/partText`（`session-transcript/src/render.ts:276-294`）把图片/附件渲染成 `[image: 名字]`/`[attachment: 名字]`，**不会取回附件内容**。附件（输入框粘贴的图）在 `<dataRoot>/artifacts/composer-attachments`（`home-layout.ts:27`），内容里是绝对路径引用。Harbor 的 `instruction.md` 只能放文本，所以附件无法原样回放（应在报告写明，或把带附件的会话直接跳过）。排队消息/steer 有 `data.source==="steer"` 等（render.ts:71），首条消息要排除 `agent/inbox/spliced`。
- **工作区路径**：`resolveSessionWorkspaceRoot(header, events, fallback)`（`packages/session/session-journal/src/workspace.ts:5`）：最后一条 `session/workspace-set` 优先，其次 `header.cwd`。`worktree` 在 `header.worktree`（header.ts:47）；`RuntimeSessionListItem.workspaceRoot`（`S/runtime-v2/runtime.ts:24`）也能直接给。
- **用的模型**：只在 `request/header` 事件里：`{requestId,turnId,stepId,routeId,model,contextWindow,attempt,agentMode,...}`（`S/runtime-v2/core-events.ts:34`；写入 `packages/core/agent-loop/src/loop.ts:341`）。`model` 是**请求用的 api 模型 id（`prepared.request.model`）**，不是桌面的 ModelKey；`header` 里没有模型。要映射回"现在有没有连接可用"，需要桌面侧按 id 查连接，见第 5 节缺口。取第一个/最后一个 `request/header` 即可；`stats-read-model/src/usage-activities.ts:61`、`client/src/sessions/chat.ts:338` 已有读法可参考。
- **轨迹**：`<dataRoot>/sessions/<id>/transcript.md`（`transcriptPath(dataRoot, id)`，`session-transcript/src/paths.ts:14`；README 说明由 `backfill()` 补齐，`SessionTranscriptService.render(sessionId)`）；原始日志 `journal.jsonl`。命令行评估里的轨迹见第 4 节。
- 注意：被删/归档/失败会话 `inspect` 可能返回 `header:null`（见 `session-transcript/src/plugin.ts:21` 的类型）；`harnessEngineer` 标记的会话要排除；子 Agent 会话（lineage delegation）的第一条消息不是用户写的。

## 4. 评估里每次运行的轨迹

**产物位置**：适配器 `--out /logs/agent --json`，stdout/stderr 重定向到 `/logs/agent/stdout.json`、`stderr.log`（actspace_agent.py:78-88）。`/logs/agent` 是 Harbor 挂载到宿主的 trial 目录下的 `agent/`，不需要额外"收回"：Harbor 的 `populate_context_post_run` 读 `self.logs_dir/result.json`（actspace_agent.py:93-98），`results.ts` 读 `<jobDir>/<trial目录>/agent/result.json`、`agent/stderr.log`（results.ts:86-100），测试夹具也在 `<jobDir>/<name>/agent/result.json`（service.test.ts:31）。所以宿主路径是 `<resultDir>/<jobName>/<trial目录>/agent/{trace.jsonl,final-response.md,result.json,stdout.json,stderr.log,instruction.md}`；trial 与版本的对应靠 `<trial>/result.json` 的 `config.agent.kwargs.variant`（results.ts:84-87）。
- `writeArtifacts`（`apps/cli/src/artifacts.ts:14-29`）写 `result.json`（含 `finalText`、`totalUsage`、`error`、`snapshot`）、`trace.jsonl`（**完整 durable events**，一行一个 `SessionEventEnvelopeV1`，`apps/cli/src/runtime-v2/run.ts:58` 来自 `inspectEvents`）、`final-response.md`、可选 `context-snapshots/`。

**够不够喂判定**：`trace.jsonl` 信息够全，但太大太脏（含 `request/system-prompt`、`request/tools`、`request/context` 的整份快照、`assistant/chunk` 流片段）。不要直接喂。现成工具：`session-transcript` 的 `foldTranscript(events, inheritedThroughSeq)` + `renderTranscript(header, state)`（`render.ts:127-155`，已从 index 导出）能把一份 events 数组渲染成 Markdown：用户消息和助手文本原文保留，**每条工具调用/结果压成一行并按 200 字符截断**（`LINE_LIMIT=200`，`render.ts:40,296-298`）。`trace.jsonl` 恰好是 `SessionEventEnvelopeV1[]`，可直接 fold，但 `renderTranscript` 要 `header`（trace 里没有，需要自己造一个最小 header 或只用 `state.blocks` 拼接，注意 `header.lineage` 为空）。**没有**对整条轨迹的总长度截断/摘要工具（`results.ts` 里只有 `stderr.slice(-16384)` 和 `clip(text,120)`）。判定前需要自己加总预算（例如每条轨迹 N 字符，超出时保留头部指令、尾部最终回答，中间工具行等比抽样），并在提示里提供 `final-response.md` 全文。

## 5. 评估插件能不能发辅助 LLM 请求；模型连接

**辅助 LLM（App 内的模型服务，不是容器里）**：
- `llm.service`（`LlmServiceContract`，插件 `@actspace/llm-service`，scope global，`packages/llm/llm-service/src/manifest.ts:2`）：`prepare/prepareAsync({routeId,model,messages,tools?,sessionId?,signal})` 然后 `dispatch()` 读流；`routes.list()` 有 `default`、`utility`、`auto-review` 等（`packages/host/desktop-app/src/complete-text.ts:5-8`）。**最简参考实现是 `completeText(llm, {messages, purpose:"utility", sessionId?, signal})`**（`complete-text.ts:3-31`，不带 recorder 时不记账）；压缩的是 `LlmCompactionSummarizer`（`packages/context/context-compaction/src/summarizer.ts:23-44`，`prepareAsync` + `completeAuxiliaryText`）。
- `llm.auxiliary-requests`（`LLM_AUXILIARY_REQUESTS_SERVICE`，`packages/llm/llm-service/src/auxiliary-request.ts:40`）：把一次辅助请求的 start/end 事实写进**某个 Session 的 Journal**（`llm/auxiliary-start/end`）。`AuxiliaryRequestOwner` 只允许 `purpose: "session-title"|"compaction"|"image-inspection"|"auto-review"`（auxiliary-request.ts:5-16），且必须带 `sessionId`。评估插件当前不注入它也不注入 `llm.service`（`E/src/manifest.ts:13-15` 只有 `actspace.host.session`+可选 `actspace.host.model-connection`）。
- 评估插件要发判定请求有两条路：(a) 轻：`manifest.optionalInjects` 加 `llm.service`，不用 recorder，用 `utility` 路由，仿 `completeText` 的 else 分支（只记结果，不进任何 Journal 账）；(b) 重：加 `llm.auxiliary-requests`，需要扩展 `AuxiliaryRequestOwner` 增加 `"replay-judge"` 且 `sessionId` 用工程师会话（要在 `edits.ts` 里把 `record.sessionId` 传到评估请求）。**建议 (a)**，因为评估本来不属于任何会话；要不要记账需你定。
- 全局插件注入 `llm.service` 有先例（`desktop-app` manifest `injects: [... "llm.service","llm.auxiliary-requests"]`）。

**模型连接（V2 里"从应用配置的模型连接取"的实现）**：
- 接口：`ModelConnectionPort.resolveDefaultModel()`（`S/harness-evaluation.ts:~118-125`，服务 id `actspace.host.model-connection`，`E/src/types.ts:14`）。
- 桌面实现：`createDesktopModelConnectionPort(models)`（`apps/desktop/src/main/runtime-v2/model-port.ts:84-97`）调 `models.resolveMainModel()`，取 `definition.apiModel/provider/api`、`providerRuntime.apiKey/baseUrl/authScheme/transport.proxyUrl`；在 `desktop-host-adapter.ts:112` 注册。独立 Host：`createEnvModelConnectionPort`/`createHostModelConnectionPort`（`packages/host/agent-host/src/node-ports/model-connection.ts:6,18`）。
- **缺口**：端口**只有 `resolveDefaultModel()`，不接受"指定模型"**。桌面的 `resolveMainModel(requested?)`（model-port.ts:40）本身支持传 ModelKey，但 Journal 里没有 ModelKey（只有 `request/header.model` = api 模型 id）。要做"用原会话模型，没有连接时回退默认并写明"，要给端口加 `resolveModel?(modelId): Promise<ResolvedModelConnection|undefined>`（桌面侧按 apiModel 在可用模型里找；找不到返回 undefined）。这是接口扩展，要在方案里写明。
- 评估时每个 Harbor job 只传一个模型（环境变量 `LLM_PROVIDER/<PROVIDER>_API_KEY` 等，`environment.ts:38-43`；`agents[].model_name`）。回放用"原会话模型"时三道题的模型可能不同：同一个 job 里 agent 的环境变量是进程级（`ActSpaceAgent._environment` 读 `os.environ`，actspace_agent.py:25-32），所以**按模型分 job**（每个不同模型一次 `harbor run`，各自注入环境）；或者折中：所有回放题统一用评估默认模型，并写明（更简单，V3-03 4.3 第 5 点的"原会话模型"代价较大）。

## 6. 评估位置（本机/云端）

读 `readEvolutionSettings(dataRoot).evaluation.place`（`packages/harness-evolution/harness-repo/src/evolution-settings.ts:17`；类型 `S/harness-evolution-settings.ts:21-32`，`place: "local"|"cloud"`，默认 `local`，文件 `<dataRoot>/harness/evolution/settings.json`）。`service.ts:91` 已读出 `settings.place`；`docker.ts:17` 云端分支。回放只在 `place==="local"` 且 Docker 可用时跑；`checkEnvironment` 的 `docker` 项（`environment.ts:6`）可复用，但当前 `required` 对 Python/Harbor/Docker 都是必需项（云端时 Docker 也被要求，见 `environment.ts:6-8,10`）。

## 7. 建议的实现方式

1. **挂载点**：新增 `E/src/replay.ts`（建题、读轨迹、判定、写结果），`service.ts` 在 Harbor 循环前（拿到 `docker`、`connection`、`controller` 后，约 125 行）用 `Promise.allSettled([harborEval(), replay()])`，两者共享 `docker.env`/`controller.signal`/`logPath`/`secrets`；回放失败只产出 `replay:{status:"skipped"|"error"}`，绝不影响 `outcome.status`。`request` 加可选 `replay?: string[]`（`HarnessEvaluationRequest`），`PluginEditSubmitInput`/`tools.ts`/`edits.ts` 把 `replay` 经 review 里存的字段传到 `#evaluate`；主动修改忽略。
2. **取会话数据**：评估插件 manifest 加 `optionalInjects: ["session.storage", "llm.service"]`，用 `TRANSCRIPT_STORAGE_VIEW` 同款 `serviceView`；写一个只读函数 `readReplaySession(storage, id)` → `{firstUserText, hasAttachments, workspaceRoot, modelId}`（`user/message`+`surfaceNode`、`resolveSessionWorkspaceRoot`、第一条 `request/header.model`）。首条消息含图片/附件时跳过并写原因。
3. **建题（每个会话一个目录，放 `<resultDir>/replay/tasks/<sessionId>/`）**：`instruction.md`=原文；`task.toml`=`version="1.0"`，`[agent] timeout_sec`（如 1200）、`[environment] build_timeout_sec`；`environment/Dockerfile`=`FROM <基础镜像> ; WORKDIR /workspace ; COPY workspace/ /workspace/`；`environment/workspace/` = 工作区副本；无 tests/。复制：`git ls-files -z --cached`（只跟踪文件；可参考 `apps/desktop/src/main/workspace-fs-service.ts:245-250` 的调用方式，注意要 `--cached` 不要 `--others`）逐个 `cp` 并累计大小，超 200MB 跳过该会话；非 git 目录递归复制并同样限额，跳过符号链接和超大/二进制外部路径（要防止路径逃出工作区）。
4. **跑 Harbor**：单独 `harbor run -c replay-<model>.json`，`verifier.disable:true`、`n_attempts:1`、`datasets:[{path: replay/tasks}]`、`agents` 两份（current/candidate，同 `actspace_agent:ActSpaceAgent`），`jobs_dir=<resultDir>/replay`。`replay` 的 job 里用适配器新增的可选 kwargs 上传 `AGENTS.md` 和 `skills/` 到 `/installed-agent/data/`（来源：当前版本 vs 候选版本的全局规则/Skill——**候选版本改了它们**，所以两边各自一份，要由修改流程提供两份目录，不能共用用户主目录；这块 V3-01/02 的"上下文文件"是否已有产物目录没有核实）。
5. **读轨迹**：新写 `readReplayTrials(jobDir)`，遍历 trial 目录，读 `result.json` 的 `config.agent.kwargs.variant` 和 `config.task.path`、`agent/trace.jsonl`、`agent/final-response.md`、`agent/result.json`；不要复用 `readResults`（要求 reward）。
6. **压缩轨迹**：对每条 `trace.jsonl` 逐行 `JSON.parse`→`foldTranscript`→取 `state.blocks`（含用户任务、助手文本、一行一条工具），再加总预算截断（头+尾保留，中间抽样）；附最终回答全文（同样限长）。
7. **判定**：随机分配甲/乙；提示词读文本条目 `prompt/replay-judge`（V3-02 的机制，我没核实实现位置）；用 `llm.service` 的 `utility` 路由，要求 JSON/固定格式回答"甲更好|乙更好|没看出区别"+一句理由，解析失败记 `unknown`；换算回 `improved/worse/same`，并把甲乙对应关系写进结果以便复核。
8. **写结果**：`outcome.replay`（见第 2 节），`report.json` 一并落；每会话保留两边的 `trace.jsonl` 副本路径，供自进化页"打开两条轨迹"（V3-03 4.5）。`passive.ts:evaluationVerification`（edits.ts 提交信息的"评估"字段）要加一行回放摘要。
9. **跳过条件**：`place==="cloud"` → `skipped("评估设在云端")`；Docker 检查不过 → `skipped("没有 Docker")`；无可回放会话 → 不写 `replay`。

## 8. 没查清的/风险

- **"评估镜像"没有现成定义**：仓库没有基础镜像名；适配器要 `apt-get`+联网下载 Node（actspace_agent.py:47-60），选镜像必须 Debian/Ubuntu 系且 arm64/x64 都有；首次构建慢，代理注入沿用 `prepareDockerEvaluation`（`ACTSPACE_CONTAINER_PROXY_URL`）。
- **没有判分器**没有在 Harbor 里实跑验证：从源码看 `verifier.disable:true` 可行，但 `readResults` 之外的统计（Harbor 自带 `result.json` 的 stats/metrics、`task_checksum`、`n_completed_trials`）是否在 disable 时仍生成未验证（需 V2-02 §11 同样的 hello-world 实跑）。
- **模型**：Journal 只有 api 模型 id，没有 ModelKey；`ModelConnectionPort` 无"指定模型"接口，必须扩展；多模型要分 job。云端用 Daytona 跳过，不涉及。
- **全局规则/Skill 的版本差异**：候选版本改动的规则/Skill 是否在 `harness/artifacts` 产物里还是在用户主目录，要看 V3-01/V3-02 的最终落盘位置（本次未查实现）；`--data-dir` 容器里的 `AGENTS.md`/`skills/` 是否被 CLI `run` 读取（会走 `rules`/`skills` 发现）只从代码路径推断，没实跑。CLI `--workspace` 读取项目级 `AGENTS.md` 来自工作区副本。
- **工作区副本的安全**：会话工作区是用户私有内容；`git ls-files` 不含未跟踪文件但可能含 `.env` 之类已跟踪的密钥，容器里的 Agent 会看到，且判定请求会把轨迹发给辅助模型。需要决定是否排除常见密钥文件名、以及轨迹里的泄露脱敏（可复用 `runCommand` 的 `secrets` 擦除只对评估的 key 有效，不对工作区里的密钥）。
- **附件/mention**：首条消息可能是 parts 数组，含 composer mention/annotation（`packages/core/agent-loop/src/test/composer-references.test.ts` 说明有这类结构），原文回放会丢这部分上下文；本次没逐一核实其 JSON 形状。
- **并发与资源**：Harbor 评估（4 并发）+ 回放（6 个 trial）同时跑，Docker 资源争用可能让 Harbor 评估变慢甚至出环境异常被判重试；整次 2 小时上限（service.ts:34）是否要给回放单独超时/子预算，要定。
- **轨迹长度**：没有现成总长度截断；`trace.jsonl` 含大 snapshot，务必先 fold 再截断，否则一条轨迹就能超出辅助模型上下文。
- 会话被回退（`session/rewound`）、分叉继承事件（`inheritedThroughSeq`）时"第一条用户消息"的含义，沿用 transcript 的规则（render.ts:155-158），没有额外验证。
