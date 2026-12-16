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

不合法 frontmatter、ID 或 description 不进入 catalog。当前没有单条 Skill warning/shadowed DTO；目录读取失败会跳过，已发现文件读取失败可能传播为发现失败，不能承诺所有错误都只产生 warning。

## 发现根与去重

按以下顺序扫描，先加入的相同 `id` 生效：

1. `<workspaceRoot>/.actspace/skills/`
2. `<workspaceRoot>/.agents/skills/`
3. `<workspaceRoot>/.claude/skills/`
4. `<主目录>/skills/`（`dataRoot` 下的 `skills/`，桌面端和命令行就是 `~/.actspace/skills/`；用户自己放的和设置里安装的都在这里）
5. `<home>/.agents/skills/`
6. `<home>/.claude/skills/`

每个根按目录名稳定排序，递归深度上限为 6，每根最多处理 512 个 `SKILL.md`。重复判断使用 `id`，不是显示名称。Catalog 保留来源和绝对路径；来源标识按根目录依次是 `.actspace/skills`、`.agents/skills`、`.claude/skills`、`actspace-home`（界面显示「主目录」）、`agents-user`、`claude-user`。旧的 `<dataRoot>/.actspace/skills` 根和 `actspace-userData`、`actspace-userData-legacy` 标识已删除。主目录、规则文件的两条链和开发版隔离见[目录布局设计](../core-directory-layout.md)第 5、6 节。

## Prompt 与正文读取

Host 在每轮开始时读取 `settings.skills.disabled`，按有效条目的 ID 或历史显示名匹配。先合并项目、上下文文件包、主目录、用户和官方来源，再过滤给模型的目录。同 ID 被禁用时，优先级较低的副本也不会补位。设置页仍可管理被禁用的条目。切换开关从下一轮起生效，当前轮的多次模型请求沿用同一份选择。

`core/skills-catalog` 提供 `id/name/description/location/source` 与内容摘要，不包含正文。Chat 模式不注入工作区 Skill 目录。

模型可用通用 `read_file` 按 catalog 的绝对 `location` 读取正文，再相对 `SKILL.md` 所在目录探索资源。没有 `load_skill` 专用工具。

另有显式选择入口：`core/selected-skills` contributor 根据 selected IDs 读取正文，每份最多注入 65,536 字符；缺少选中 ID 或读取失败会让该 required contributor 失败。不能把这一入口误写成“正文只能通过工具读取”。

当前没有独立 Skill 正文持久库或不可压缩标记。已读内容遵循 Session Surface 与通用压缩规则，需要时重新读取。`allowed-tools` 等附加 frontmatter 不授予权限。

## 所有权与安全

- `packages/context/prompt/src/host-context.ts`：读取全局和项目两条规则链，发现 Skills，形成 prompt source。
- `packages/skill/skill/src/` 负责发现文件、建立目录并处理桌面端安装与卸载。提示段由 `packages/context/prompt/src/skills/` 提供。
- `packages/core/runtime/src/harness/agent-factory-plugin.ts`：在 Harness 内装配 contributor，按 Agent mode 选择来源。
- 文件工具：按统一 Tool Runtime 的读取权限执行正文与资源读取。
- Host：负责来源目录与凭据边界；renderer 不直接读本地 Skill 文件。

不扫描误拼目录，不自动安装、执行脚本或放宽 workspace/Session 权限。未来缓存、文件监听和更完整 YAML 支持需明确新增合同。

## 验证入口

`packages/context/prompt/src/test/host-context.test.ts`、`context-sources.test.ts` 与 contributor 测试覆盖根目录优先级、去重、目录注入、显式正文及 Chat 隔离。脚本执行的真实权限和副作用仍由工具验收负责。
