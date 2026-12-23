# Agent Skill 设计与加载规范

当前 v2 Skill 发现、catalog 与按需正文加载规范，对照 `packages/context/prompt/src/skills/` 校准。

## 目标与内容

Skill 用目录保存任务方法。`SKILL.md` 提供名称、触发描述与使用步骤；相邻 `references/`、`scripts/`、`assets/` 按需读取。发现 Skill 不执行脚本，不改变工具权限。

```text
<skill-root>/<skill-name>/SKILL.md
<skill-root>/<skill-name>/references/
<skill-root>/<skill-name>/scripts/
<skill-root>/<skill-name>/assets/
```

典型 frontmatter：

```yaml
---
name: frontend-design
description: Use when building or reviewing frontend interfaces.
---
```

当前解析器只提取简单的逐行键值，不是完整 YAML 解析器。内部 `id` 优先取 frontmatter `id`，其次 `name`，最后目录名；必须匹配小写字母数字/连字符规则且不超过 64 字符。`description` 必须非空且不超过 1,024 字符。`name` 缺省时采用 `id`。

本地文件允许开头有一个 UTF-8 BOM，换行可以是 LF 或 CRLF。Windows 的文件名匹配不区分大小写，解析目录名时兼容盘符路径的反斜杠。读取时保留原文与文件摘要。正文摘要只计算文件头之后的内容。

文件头、ID 或描述不符合规则时跳过该条目。扩展页会列出单文件读取警告并标记同 ID 的低优先级条目。运行时遇到已发现文件的读取错误仍可能终止发现。

## 发现根与去重

按以下顺序扫描，先加入的相同 `id` 生效。扩展列表和运行时都按目录遍历顺序确定优先级，按显示名排序只影响展示。

1. `<workspaceRoot>/.actspace/skills/`
2. `<workspaceRoot>/.agents/skills/`
3. `<workspaceRoot>/.claude/skills/`
4. 已加载的上下文文件包中的 Skill
5. `<主目录>/skills/`（桌面端和命令行默认为 `~/.actspace/skills/`，含手动放入和通过扩展页安装的内容）
6. `<home>/.agents/skills/`
7. `<home>/.claude/skills/`
8. 随应用提供的官方 Skill

按目录名排序，递归深度上限为 6，每个扫描根最多处理 512 个 `SKILL.md`。目录保留绝对路径及来源，依次为 `.actspace/skills`、`.agents/skills`、`.claude/skills`、`package:<包名>`、`actspace-home`（界面显示「主目录」）、`agents-user`、`claude-user`、`actspace-official@<版本>`。主目录、规则文件的两条链和开发版隔离见[目录布局设计](../core-directory-layout.md)第 5、6 节。

## Prompt 与正文读取

Host 在每轮开始时读取 `settings.skills.disabled`，按有效条目的 ID 或历史显示名匹配。先合并项目、上下文文件包、主目录、用户和官方来源，再过滤给模型的目录。同 ID 被禁用时，优先级较低的副本也不会补位。设置页仍可管理被禁用的条目。切换开关从下一轮起生效，当前轮的多次模型请求沿用同一份选择。

系统提示词中的 `core/skills-catalog` 提供 `id/name/description/location/source` 与内容摘要，不包含正文。目录或正文文件发生变化时允许更新系统提示词，改变本轮选择不触发更新。Chat 模式不注入工作区 Skill 目录。

模型可用通用 `read_file` 按 catalog 的绝对 `location` 读取正文，再相对 `SKILL.md` 所在目录探索资源。没有 `load_skill` 专用工具。

显式选择时，`core/selected-skills` 按 ID 读取正文，每份最多注入 65,536 个字符。正文附在对应用户消息之后，不进系统提示词。未选时不生成空段或 `[]`。已选条目被禁用、移除或不可读时，本轮在请求模型前失败。会话中指出失效的 Skill 标识，并提示移除后再发。错误里不展示文件路径或底层异常。

有会话存储时，[上下文引擎](../../../packages/context/context-engine/src/engine.ts)将选中正文作为 `persistent` 补充内容保存，用 `afterEventSeq` 指向相应用户消息序号，并记录 `turnId`。Chat 组装上下文时会过滤这类补充内容。持久化不代表每次都注入或永不压缩。`allowed-tools` 等附加 frontmatter 不授予权限。

## 所有权与安全

- `packages/context/prompt/src/host-context.ts`：读取全局和项目两条规则链，发现 Skills，形成 prompt source。
- `packages/skill/skill/src/` 负责发现文件、建立目录并处理桌面端安装与卸载。提示段由 `packages/context/prompt/src/skills/` 提供。
- `packages/core/runtime/src/harness/agent-factory-plugin.ts`：在 Harness 内装配 contributor，按 Agent mode 选择来源。
- 文件工具：按统一 Tool Runtime 的读取权限执行正文与资源读取。
- Host：负责来源目录与凭据边界；renderer 不直接读本地 Skill 文件。

不扫描误拼目录，不自动安装、执行脚本或放宽 workspace/Session 权限。未来缓存、文件监听和更完整 YAML 支持需明确新增合同。

## 验证入口

`packages/context/prompt/src/test/host-context.test.ts`、`context-sources.test.ts` 与 contributor 测试覆盖根目录优先级、去重、目录注入、显式正文及 Chat 隔离。脚本执行的真实权限和副作用仍由工具验收负责。
