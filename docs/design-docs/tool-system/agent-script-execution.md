# Agent 脚本执行设计

本文说明模型如何通过 Bash 或 PowerShell 运行脚本，涵盖解释器、临时目录、命令审批和指引。外部调研见[参考资料](../../references/script-execution-harness-survey-20261109.md)。

## 1. 如何选择工具

读取 PDF、Word、PPT 文字时，优先使用可用的 `read_document`，外发条件与识别范围见[文档解析](agent-deep-search-and-document-parsing.md)。工具未启用或未连接时，可按格式选择本机脚本。表格、数据清洗和生成文件按需使用 Python 或项目已有环境。

主机提供随包 Python 后，命令工具可调用 `actspace-python`。下表给出 Bash 示例。Windows 使用[PowerShell](agent-windows-shell.md)及其语法。

| 方式 | 适用 | 形态 |
|---|---|---|
| 内联执行 | 一次性计算、探测、小转换 | `actspace-python -c 'print(1 + 1)'` |
| 写文件再执行 | 复杂、可复用、要交付 | 用 `write_file` 写到临时目录或工作区，再运行 `actspace-python report.py` |

## 2. 五层结构

```
指导层   系统提示词小节 + 官方 Skill（docx / xlsx / pptx / pdf / data）
展示层   bash 卡片识别脚本：代码块渲染、审批卡摘要
执行层   Bash 按引号和命令结构分类。Windows 使用独立的 PowerShell 插件
运行时层 随包 Python 3.12 和锁定的 wheel。只调整命令子进程的环境
安全层   沿用现有沙箱与权限模型，零新权限域
```

### 2.1 Bash 命令规则

[命令规则](../../../packages/shell/tool-shell/src/command-rules.ts)先按引号和 Shell 语法切词，再判断操作符与各段简单命令。下表列出语法层的检查，命令仍受权限和执行环境限制。

| 语法 | 处理 | 理由 |
|---|---|---|
| 单引号内任意字符 | 放行 | shell 不展开 |
| 双引号内 `$`、反引号 | 拒绝 | 会展开；其他字符放行 |
| 未加引号的 `$`、反引号 | 拒绝 | 变量 / 命令替换无法分类。不放行 `$TMPDIR`：临时目录的绝对路径由环境事实给出 |
| 未加引号的 `( )`、`{ }`、`<( )`、`>( )` | 拒绝 | 子 shell、花括号展开、进程替换 |
| 控制操作符 `;` `&&` `\|\|` `\|` `&` | 放行；按它们切成简单命令，**每条简单命令单独分类** | 管道的每一段都经过 `eval` / `rm` 等规则 |
| 输出重定向 | 词法检查只接受工作区或系统临时目录内的目标，拒绝 Git 元数据路径和不确定的路径展开。另允许 `/dev/null`、`/dev/stdout`、`/dev/stderr` 和 `2>&1` 等描述符复制 | 通过词法检查后仍受实际沙箱可写范围限制，会话临时目录与系统临时目录可能不同 |
| 输入重定向 `<` | 放行 | 读权限由沙箱（凭据目录不可读）与审批管 |
| heredoc `<<` / here-string `<<<` | heredoc 要求带引号的分隔符（`<<'EOF'`），正文不参与命令分类。here-string 按输入重定向处理 | 前者防止正文展开，后者沿用普通参数规则 |
| `eval` `source` `.` `exec` 等 shell 内建 | 维持拒绝 | shell 层动态执行 |
| `rm` / `rmdir` / `mv .git` 规则 | 维持，按简单命令应用 | 不变 |

**内联脚本不是 shell 层动态执行。** `python3 -c 'print(1)'` 对 shell 来说只是一个带参数的程序，和 `python3 x.py` 的能力面完全一样；权限模型第 16 节说的"动态执行"指 `eval`/`source` 这类改变 shell 自身行为的内建，不包括解释器参数。`-c` / `-e` / heredoc 正文视作不透明字符串，不按 `;` 切段（否则 `print(1); import os` 会被当成两条 shell 命令）。

拒绝文案必须给出下一步（OpenHands `terminal` 工具的做法），例如：

- 双引号里有 `$`：`Wrap inline script source in single quotes, or write it to a file and run the file.`
- heredoc 分隔符未加引号：`Quote the heredoc delimiter (<<'EOF') so the body is not expanded.`
- 重定向越界：`Redirection targets must stay inside the workspace or the temp directory.`

### 2.2 Bash 解释器的会话前缀授权

[命令前缀分析](../../../packages/shell/tool-shell/src/command-prefix.ts)识别 `python`、`python3`、`actspace-python` 和 `node`。可复用的前缀为解释器名，仍需满足[权限模型](../execution-safety/agent-tool-permission-model.md)的沙箱、路径与授权要求。

- 首个参数为脚本文件时，将脚本路径加入 `queryPaths`，要求位于工作区或会话临时目录。
- Python 的 `-m` 形式检查模块名，排除顶层模块 `pip`、`ensurepip`、`venv`。这一检查不能证明模块来自标准库。
- 单独的 `--version` 以及 Node 的 `-v` 可复用。内联源码、其他前导选项、管道、重定向和 heredoc 不提供可复用前缀。
- `pwsh` 使用自己的权限域，目前没有命令前缀授权。

### 2.3 运行时层：随应用发布的 Python

照 DSH（deepseek-harness）仓库里 primary-runtime 构建脚本的做法：`astral-sh/python-build-standalone` 3.12 + 锁定 wheel（URL + sha256）清单，构建脚本下载、校验、剪掉 `test/` 目录、生成 `runtime.json`（platform、arch、python 版本、包版本表、digest）。打包位置 `Contents/Resources/app/runtime/python/`，与 `nono`、`browser-components` 同级；`scripts/release-package.sh` 已有 Resources 下松散可执行文件单独签名的先例。

| 层 | 内容 | 位置 |
|---|---|---|
| 核心层（随包） | CPython 3.12.16（python-build-standalone `install_only_stripped`）；openpyxl、XlsxWriter、python-docx、python-pptx、lxml、Pillow；pypdf、pdfplumber（含 pdfminer.six、pypdfium2——PDF 页渲染成图，配 `inspect_image`） | macOS `Contents/Resources/app/runtime/python/`，Linux / Windows `resources/app/runtime/python/` |
| 扩展层（按需） | numpy、pandas、markitdown | `<dataRoot>/runtime/python-ext/<digest>/`，sha256 校验；设置 › 扩展 › 插件 › 命令行 行下的「脚本运行时」面板手动下载；离线把 wheel 放到 `runtime/python-ext/wheels/` |

实现与初稿的两处差异：markitdown 进扩展层（依赖 magika → onnxruntime，不适合随包）；pypdfium2 是 pdfplumber 的依赖，随核心层一起发。扩展层不用 `.pth`，由核心层 `site-packages/sitecustomize.py` 读 `ACTSPACE_PYTHON_EXT` 后 `site.addsitedir`（shim 以 `-E -s -X utf8` 启动，`PYTHON*` 变量被忽略，这个名字不受影响）。实现细节见 `packages/shell/python-runtime/README.md`。

许可约束：**不用 PyMuPDF（AGPL）**；PDF 渲染用 pypdfium2（Apache / BSD）。包集与 anthropics `skills/pdf`（Apache 2.0）一致：pypdf 读写、pdfplumber 抽文本和表格。

**暴露方式——不新增工具。** DSH 用 `load_workspace_dependencies` 工具返回路径；ActSpace 用两个更轻的手段：

- `bash` 和 `pwsh` 都可将随包 Python 的 shim 目录置于子进程 PATH 前，并设置 `ACTSPACE_PYTHON` 和可用时的 `ACTSPACE_PYTHON_EXT`。Windows 用 `actspace-python.cmd`。不替换项目的 `python3` 或虚拟环境。
- 系统提示词的 `host/scripting-facts` 只保留会话脚本目录 `scratchDirectory`、随包 Python 版本和 `corePackages`。没有随包运行时时沿用系统解释器。`dataExtension.installed` 随 `runtime-state` 补充追加到消息尾部，安装或移除扩展不改系统提示词。

### 2.4 临时脚本放哪：会话临时目录为主，工作区只放交付物

Host 为每个会话提供 `<主目录>/tmp/scripts/<sessionId>/`。同一主目录下路径只取决于会话 id，不含进程 UUID。重启后仍用这个绝对路径，目录被清理后按原路径重建。临时脚本和中间产物放这里，交付物写在工作区正式位置。

| 使用方 | 指向同一会话目录的字段 |
|---|---|
| 系统提示词 | `host/scripting-facts.scratchDirectory` |
| Bash | `TMPDIR`、`ACTSPACE_SCRATCH` |
| PowerShell | `TEMP`、`TMP`、`TMPDIR`、`ACTSPACE_SCRATCH` |

**共享。** 普通委派的子智能体用自己的目录。`agent_fork` 委派时由 Agent 工厂通过 `ProcessHostGrant.scratch.share` 绑定父会话目录，释放 scope 时撤销绑定。fork 的模型事实、环境变量、沙箱和文件工具都使用父会话目录。`scripts/test/host-subagent-fork-cache-process.test.mjs` 验证父子请求前缀一致。

**权限。** `agent-factory-plugin.ts` 的 `isHostWritablePath` 按当前会话解析实际目录。脚本目录的授权只覆盖这个目录及其内部的真实路径。不得授权整个 `tmp/`、`tmp/scripts/`、其他会话目录或经链接越界的目标。读、写、编辑免工作区范围审批，删除仍询问。沙箱的临时可写范围与此一致。插件编辑目录沿用独立授权。

**清理。** Harness 卸载、会话关闭和 Host 退出都不删除目录。Host 启动时和此后每小时检查 `tmp/scripts/`，不跟随链接，不修改工作区和会话日志。

- 同一进程内打开、运行或正在关闭的会话始终保留目录。子会话使用父目录时，直到最后一个共享该目录的 fork 释放才允许清理。移走目录前再次确认无人使用。
- 连续 7 天没有活动才按闲置清理。活动时间取会话 `journal.jsonl` 与脚本目录及其子文件的最近修改时间。临时 CLI 会话没有持久日志，按脚本目录和内容的活动时间计算。
- 提前清理要求 Host 曾看到该会话的持久日志，在脚本目录外留有持久化标记，且本次能访问 `sessions/` 并确认对应会话目录已删除。只有命令日志、未加载会话或缺少持久化记录都不足以判定删除。

### 2.5 指导层：提示词小节与官方 Skill

`packages/context/prompt/src/core-contributors.ts` 新增 `coreScripting()`，控制在十行内：

- 一次性计算 / 探测用 `actspace-python -c '...'`，单引号包裹。
- 需要复用、交付或超过约 20 行：`write_file` 到 `ACTSPACE_SCRATCH` 再执行；要留给用户的脚本写到工作区正式位置。
- 工具输出只回头 8000 字符：大结果写文件再 `read_file` / `grep`，不要重跑。
- 不要 `pip install`，不要找系统 Python；处理**用户项目**的代码时用项目自己的解释器 / venv。
- PDF / Office：工具列表里有 `read_document` 时先用它读 PDF、Word、PPT 的文字（扫描件也行）；没有它、以及表格，装了数据扩展用 markitdown，否则用随包库读（pypdf、python-docx、openpyxl）；要看版面时用 pypdfium2 渲染页面后 `inspect_image`。

官方 Skill 放 `packages/skill/official-skills/skills/`：`office-docx`、`office-xlsx`、`office-pptx`、`pdf`、`data-analysis`。前四个改编自 anthropics `skills/{docx,xlsx,pptx,pdf}`（Apache 2.0，各目录带 `LICENSE.txt`，根 `NOTICE` 登记来源）：只移植 SKILL.md 的指导并改写为 `actspace-python` + 随包库、临时文件放 `$ACTSPACE_SCRATCH`、不 `pip install`；上游依赖 LibreOffice / Node 库的脚本（`recalc.py`、docx 的 OOXML 工具链）不移植，只有 `pdf/scripts/pdf_to_images.py`（pypdfium2 渲染）随 Skill 发布。Skill 脚本**不写、只执行**：`actspace-python <skill路径>/scripts/pdf_to_images.py in.pdf out/`，不复制进工作区。现有机制（catalog 注入描述、模型用 `read_file` 按需读正文，无需 `load_skill`）直接复用，见 [Skill 加载](agent-skill-loading.md)。Chat 模式不注入工作区 Skill catalog，官方 Skill 的注入范围随现有规则。

### 2.6 展示层

脚本命令的识别器 `detectScriptCommand` 放在 `@actspace/shared/runtime-v2`（`script-command.ts`），tool-shell 与 renderer 共用：只认 `python` / `python3` / `actspace-python` / `$ACTSPACE_PYTHON` / `node` 开头、`-c` / `-e` 带引号正文或带引号分隔符的 heredoc、或 `.py` / `.js` / `.mjs` / `.ts` 脚本文件的简单命令，后面只允许重定向；带管道、`$` 展开、多条命令的一律不认（照普通 bash 显示）。`extractResources` 对识别出的命令在 process 资源上附 `script: { language, source | path }`，经 `summarizeResource` 透传到审批摘要；renderer 按 `message.command` 再跑一次同一检测器，不依赖事件透传。展示规则（主行「Python 脚本（N 行）」、详情 `$` 行省略正文 + `ScriptSourceBlock` 代码块、超过 12 行折叠、`# script:` 文件名链到右侧面板、审批卡「运行 Python 脚本（N 行）」）写在 [中间消息区规范](../frontend/front-中间消息区规范.md) Bash 段；浏览器 mock 场景 `?mock=script-execution`。

### 2.7 安全层：零新权限域

脚本继承相应命令工具的权限。命令分类不能判断脚本内部的所有动作。

- Bash 工具沙箱默认开放网络，保护凭据路径。Linux 对 Git hooks 和配置的保护采用事后检查与恢复，详见[沙箱设计](../execution-safety/agent-沙箱设计.md)第 5 节。
- `-c` 正文不透明意味着 `rm` 分类不覆盖脚本内的 `os.remove`；`python3 x.py` 本来也不覆盖，兜底一直是沙箱而不是正则。
- 内置 Python 仅改变 Bash 或 PowerShell 子进程的环境，不修改用户 Shell 或系统 PATH。
- Bash 重定向检查独立于实际沙箱后端。无兼容后端时，默认模式要求逐次审批。
- 内联脚本与管道命令不进可复用授权。

## 3. 平台

- macOS：完整路径（nono / Seatbelt 沙箱、随包 Python、签名）。
- Linux：随包 Python 可用；沙箱不合格时走审批，与现状一致。
- Windows x64 打包 `python.exe` 和 `actspace-python.cmd`。PowerShell 的运行环境见 `packages/shell/tool-pwsh/src/execution.ts`，平台限制见[Windows 命令工具](agent-windows-shell.md)。

## 4. 与现有设计的关系

- [权限模型](../execution-safety/agent-tool-permission-model.md)第 16 节维护 Bash 准入与审批。
- [沙箱设计](../execution-safety/agent-沙箱设计.md)维护可写范围及平台差异。
- [受控子进程](agent-subprocess-runner-guidelines.md)和[后台任务](../collaboration/agent-background-tasks.md)维护命令的等待时间、输出上限与清理规则。
- [Skill 加载](agent-skill-loading.md)：官方 Skill 的发现与正文读取机制不变。
