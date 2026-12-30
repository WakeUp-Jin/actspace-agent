# Agent 脚本执行设计

本文说明模型如何通过 Bash 或 PowerShell 运行脚本，涵盖解释器、临时目录、命令审批和指引。

## 1. 如何选择工具

读取 PDF、Word、PPT 文字时，优先使用可用的 `read_document`，外发条件与识别范围见[文档解析](agent-deep-search-and-document-parsing.md)。工具未启用或未连接时，可按格式选择本机脚本。表格、数据清洗和生成文件按需使用 Python 或项目已有环境。

主机提供随包 Python 后，命令工具可调用 `actspace-python`。下表给出 Bash 示例。Windows 使用[PowerShell](agent-windows-shell.md)及其语法。

| 方式 | 适用 | 形态 |
|---|---|---|
| 内联执行 | 一次性计算、探测、小转换 | `actspace-python -c 'print(1 + 1)'` |
| 写文件再执行 | 复杂、可复用、要交付 | 用 `write_file` 写到临时目录或工作区，再运行 `actspace-python report.py` |

## 2. 分层

- 指导：系统提示词小节和官方 Skill（第 2.5 节）。
- 展示：Bash 卡片识别脚本（第 2.6 节）。
- 执行：Bash 按引号和命令结构分类（第 2.1、2.2 节）。Windows 用独立的 PowerShell 插件。
- 运行时：随包 Python 3.12 和锁定的 wheel，只调整命令子进程的环境（第 2.3 节）。
- 安全：沿用沙箱与权限模型，不加权限域（第 2.7 节）。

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
| `eval` `source` `.` `exec` 等 shell 内建 | 拒绝 | shell 层动态执行 |
| `rm` / `rmdir` / `mv .git` 规则 | 按简单命令逐条应用 | 管道和 `&&` 的每一段都要过 |

**内联脚本不是 shell 层动态执行。** `python3 -c 'print(1)'` 对 shell 来说只是一个带参数的程序，和 `python3 x.py` 的能力面完全一样；权限模型第 16 节说的「动态执行」指 `eval`/`source` 这类改变 shell 自身行为的内建，不包括解释器参数。`-c` / `-e` / heredoc 正文视作不透明字符串，不按 `;` 切段（否则 `print(1); import os` 会被当成两条 shell 命令）。

拒绝文案必须给出下一步怎么改（例如改用单引号、把脚本写成文件、给 heredoc 分隔符加引号），文案在 `command-rules.ts`。

### 2.2 Bash 解释器的会话前缀授权

[命令前缀分析](../../../packages/shell/tool-shell/src/command-prefix.ts)识别 `python`、`python3`、`actspace-python` 和 `node`。可复用的前缀为解释器名，仍需满足[权限模型](../execution-safety/agent-tool-permission-model.md)的沙箱、路径与授权要求。

- 首个参数为脚本文件时，将脚本路径加入 `queryPaths`，要求位于工作区或会话临时目录。
- Python 的 `-m` 形式检查模块名，排除顶层模块 `pip`、`ensurepip`、`venv`。这一检查不能证明模块来自标准库。
- 单独的 `--version` 以及 Node 的 `-v` 可复用。内联源码、其他前导选项、管道、重定向和 heredoc 不提供可复用前缀。
- `pwsh` 使用自己的权限域，没有命令前缀授权。

### 2.3 运行时层：随应用发布的 Python

随包的是 CPython 3.12 和一组固定的库（读写 Office 和 PDF 用），numpy、pandas、markitdown 在按需下载的扩展层。包的清单、构建、打包位置和扩展层的安装见 `packages/shell/python-runtime/README.md`。

- **不用 PyMuPDF（AGPL）。** PDF 渲染用 pypdfium2（Apache / BSD），读写用 pypdf，抽文本和表格用 pdfplumber。
- **不加专门的脚本工具，也不做常驻 REPL。** `run_python` 这类工具没有带来 Bash 做不到的能力，却要多占一份工具说明，和 `bash` 的分工也只能靠描述维持。REPL 用不上，因为 `bash` 每次调用都是新的 shell。
- `bash` 和 `pwsh` 把随包 Python 的 shim 目录放到子进程 PATH 前面，并设置 `ACTSPACE_PYTHON` 和可用时的 `ACTSPACE_PYTHON_EXT`。Windows 用 `actspace-python.cmd`。不替换项目的 `python3` 或虚拟环境，不修改用户的 Shell 或系统 PATH。
- 系统提示词的 `host/scripting-facts` 只有会话脚本目录 `scratchDirectory`、随包 Python 版本和 `corePackages`。没有随包运行时时用系统解释器。扩展层是否安装（`dataExtension.installed`）随 `runtime-state` 追加到消息尾部，安装或移除扩展不改系统提示词。

### 2.4 临时脚本放哪：会话临时目录为主，工作区只放交付物

Host 为每个会话提供 `<主目录>/tmp/scripts/<sessionId>/`。同一主目录下路径只取决于会话 id，不含进程 UUID。重启后仍用这个绝对路径，目录被清理后按原路径重建。临时脚本和中间产物放这里，交付物写在工作区正式位置。

| 使用方 | 指向同一会话目录的字段 |
|---|---|
| 系统提示词 | `host/scripting-facts.scratchDirectory` |
| Bash | `TMPDIR`、`ACTSPACE_SCRATCH` |
| PowerShell | `TEMP`、`TMP`、`TMPDIR`、`ACTSPACE_SCRATCH` |

**共享。** 普通委派的子智能体用自己的目录。`agent_fork` 委派时由 Agent 工厂通过 `ProcessHostGrant.scratch.share` 绑定父会话目录，释放 scope 时撤销绑定。fork 的模型事实、环境变量、沙箱和文件工具都使用父会话目录。`scripts/test/host-subagent-fork-cache-process.test.mjs` 验证父子请求前缀一致。

**权限。** `agent-factory-plugin.ts` 的 `isHostWritablePath` 按会话解析实际目录。脚本目录的授权只覆盖这个目录及其内部的真实路径。不得授权整个 `tmp/`、`tmp/scripts/`、其他会话目录或经链接越界的目标。读、写、编辑免工作区范围审批，删除仍询问。沙箱的临时可写范围与此一致。插件编辑目录沿用独立授权。

**清理。** Harness 卸载、会话关闭和 Host 退出都不删除目录。Host 启动时和此后每小时检查 `tmp/scripts/`，不跟随链接，不修改工作区和会话日志。

- 同一进程内打开、运行或正在关闭的会话始终保留目录。子会话使用父目录时，直到最后一个共享该目录的 fork 释放才允许清理。移走目录前再次确认无人使用。
- 连续 7 天没有活动才按闲置清理。活动时间取会话 `journal.jsonl` 与脚本目录及其子文件的最近修改时间。临时 CLI 会话没有持久日志，按脚本目录和内容的活动时间计算。
- 提前清理要求 Host 曾看到该会话的持久日志，在脚本目录外留有持久化标记，且本次能访问 `sessions/` 并确认对应会话目录已删除。只有命令日志、未加载会话或缺少持久化记录都不足以判定删除。

### 2.5 指导层：提示词小节与官方 Skill

提示词小节是 `packages/context/prompt/src/core-contributors.ts` 的 `coreScripting()`，控制在十行内。Bash 下，`write_file` 使用当前会话 `host/scripting-facts.scratchDirectory` 的绝对路径，执行脚本时给同一路径加单引号。命令检查会拒绝变量展开，官方 Skill 的 Bash 示例也不使用变量。PowerShell 仍用 `$env:ACTSPACE_SCRATCH` 访问沙箱中的临时目录。

官方 Skill 在 `packages/skill/official-skills/skills/`：`office-docx`、`office-xlsx`、`office-pptx`、`pdf`、`data-analysis`。前四个改编自 anthropics 的同名 Skill（Apache 2.0），各目录带 `LICENSE.txt`，根 `NOTICE` 登记来源；新增或更新移植内容时两处都要跟着改。只移植 SKILL.md 的指导并改成用 `actspace-python` 和随包库，依赖 LibreOffice 或 Node 库的上游脚本不移植。Skill 自带的脚本只执行、不复制进工作区。发现和正文读取见 [Skill 加载](agent-skill-loading.md)。

### 2.6 展示层

识别器 `detectScriptCommand` 在 `@actspace/shared/runtime-v2`（`script-command.ts`），tool-shell 与 renderer 共用。它只认解释器开头、带引号的内联正文或带引号分隔符的 heredoc、或脚本文件的简单命令，后面只允许重定向；带管道、`$` 展开或多条命令的一律按普通 Bash 显示。renderer 按 `message.command` 自己再跑一次检测器，不依赖事件透传。展示规则见[中间消息区规范](../frontend/front-中间消息区规范.md)的 Bash 段，mock 场景是 `?mock=script-execution`。

### 2.7 安全层

脚本继承相应命令工具的权限。命令分类不能判断脚本内部的所有动作。

- Bash 工具沙箱默认开放网络，保护凭据路径。Linux 对 Git hooks 和配置的保护采用事后检查与恢复，详见[沙箱设计](../execution-safety/agent-沙箱设计.md)第 5 节。
- `-c` 正文不透明意味着 `rm` 分类不覆盖脚本内的 `os.remove`；`python3 x.py` 本来也不覆盖，兜底一直是沙箱而不是正则。
- Bash 重定向检查独立于实际沙箱后端。无兼容后端时，默认模式要求逐次审批。
- 内联脚本与管道命令不进可复用授权。

## 3. 平台

- macOS：nono / Seatbelt 沙箱、随包 Python、签名都有。
- Linux：随包 Python 可用；沙箱不合格时走审批。
- Windows x64 打包 `python.exe` 和 `actspace-python.cmd`。PowerShell 的运行环境见 `packages/shell/tool-pwsh/src/execution.ts`，平台限制见[Windows 命令工具](agent-windows-shell.md)。

命令的等待时间、输出上限与清理规则见[受控子进程](agent-subprocess-runner-guidelines.md)和[后台任务](../collaboration/agent-background-tasks.md)。
