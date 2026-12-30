---
description: "Skill：技能的发现与目录，以及随应用发布的官方 Skill。"
kind: "package-group"
---

# skill

两个库包：`skill` 负责发现技能并建目录（`SkillCatalog`、`discoverSkills`），`official-skills` 随应用发布官方 Skill（插件开发 Skill，以及面向随包 Python 的 `office-docx`、`office-xlsx`、`office-pptx`、`pdf`、`data-analysis`）。两者都不是插件，Skill 进入模型上下文由 `context/` 里的 `context-skills` 和 `prompt` 完成。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `skill` | 库 | 库 | — | 技能目录与发现：`SkillCatalog`、`discoverSkills`、`DEFAULT_SKILL_ROOTS`；发现时包含官方 Skill 的根目录；`packageSkills`（`bundle-sources.ts`）从文本登记表的快照里取启用的插件包带的 Skill，作为一种来源 |
| `official-skills` | 库 | 库 | — | 官方 Skill 内容与路径：`officialSkillsRoot`、`actspaceDocsRoot`（`actspace-docs`，插件编写与按 Space ID 查会话的说明）、`SCRIPTING_SKILL_IDS`（脚本类 Skill 的 id），按 Node 资源路径解析 |

## 包之间怎么连

```
official-skills ──→ skill ──→ prompt（在 context/，建 Skill 目录）
       └──→ core/runtime、apps/desktop（取根路径）
```

- `skill` 依赖 `official-skills`，让官方 Skill 总在发现范围内。
- **包带 Skill 这个来源。** 自写插件包可以在 `context/skills/<id>/SKILL.md` 带 Skill，格式和别的 Skill 一样（见 [V3-02](../../docs/design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 第 6.2 节）。`context-files` 读到它们交给文本登记表；`prompt` 包（`user-texts.ts`）建 Skill 目录时调用 `packageSkills`，从登记表的快照里取启用的、有效的那些，不用模块级状态，所以 Harness 插件和 Host 各打包一份也看到同一批 Skill。顺序是项目的 Skill 之后、全局 Skill 之前，所以项目里同名的 Skill 仍然优先；id 和现有全局或官方 Skill 相同的是整个替换（要带 `base`），不同的是新增。包 Skill 的描述计入常驻用量，正文不计。
- 依赖方：`prompt` 依赖 `skill`；`core/runtime`、`apps/desktop` 依赖 `official-skills`（`actspace-docs` 的路径经 `actspaceDocsRoot` 取）。
- 想看 Skill 怎么进入上下文，见 [`context/`](../context/README.md)。

## 入口与测试

- `skill/src/catalog.ts`、`discovery.ts`、`bundle-sources.ts`；`official-skills/src/index.ts` 和包内 `skills/`。
- 测试：`pnpm --filter @actspace/skill test`、`pnpm --filter @actspace/official-skills test`。

## 怎么扩展

新增一个官方 Skill：放进 `official-skills/skills/<名>/`，需要特殊路径时在 `index.ts` 导出。脚本类 Skill 的解释器统一写 `actspace-python`、临时文件写到运行时提供的 `scratchDirectory`（Bash 命令用实际绝对路径）、不得出现 `pip install`，由 `official-skills` 的测试校验；从 anthropics/skills 改编的目录要附上游 `LICENSE.txt` 并在仓库根 `NOTICE` 登记。新增发现位置：改 `skill/src/discovery.ts` 的默认根目录。通用步骤见[总地图](../README.md)。
