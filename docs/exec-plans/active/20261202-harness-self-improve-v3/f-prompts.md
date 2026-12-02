# F 给模型看的文字（分工计划，Opus，批 2）

设计：[V3-03](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md) 第 2、5.1、7.1、7.3 节，[V3-01](../../../design-docs/自进化的方案设计/V3-01-上下文自进化-总览.md) 第 6 节。依赖：B、C、D、E 都已合进本地分支。

## 做什么

1. **Harness 工程师的提示词（`harness-engineer/src/engineer-prompt.ts`）。** 按 V3-03 第 5.1 节的表逐行改。写之前先跑 `harness_inspect` 的 `context` 查询（或读登记表的测试数据）确认实际的 id 和行为；提示词里出现的 id、参数名、查询项必须和代码一致。
2. **`actspace-docs`（`packages/skill/official-skills/skills/actspace-docs/`）。** 按 V3-03 第 7.3 节：路由表加一行，新增 `references/context.md`，改 `bundle.md`、`verification.md`、`workflow.md`。`context.md` 里放三个完整的例子：追加一条工具说明、覆盖一个系统提示段（含怎么查 `base`）、包里带一个新 Skill。改完跑 `pnpm generate:actspace-docs` 的检查模式，确认生成部分不需要更新；需要更新就报告给主会话。
3. **统一修改 Codex 写的新句子。** C、D、E 的报告（`tmp/reports/v3-c.md`、`v3-d.md`、`v3-e.md`）里列出的草稿：提交检查的报错、`context` 查询的输出写法、`plugin_edit_start` 说明里新加的话、新输入源的标题和说明、回放判定提示词 `prompt/replay-judge`。标准：模型读了就知道下一步该做什么；报错写清楚哪里错了、现在的值是什么、怎么改；不改信息内容，只改措辞和顺序。改动对应的测试断言一起改。

## 能改

- `packages/harness-evolution/harness-engineer/src/engineer-prompt.ts` 和测试
- `packages/skill/official-skills/skills/actspace-docs/`
- 第 3 项草稿所在的那几处字符串（报告里列出的位置）和断言这些字符串的测试

## 不做

- 现有文本（C 搬进登记表的原文）的措辞。
- 任何运行逻辑的改动。发现代码行为和设计不符，报告给主会话，不在提示词里迁就。
- 说明文档（I）。

## 验证

```sh
pnpm --filter @actspace/harness-engineer test
pnpm --filter @actspace/plugin-manager test
pnpm --filter @actspace/harness-evaluation test
pnpm check:docs
```

预期全部通过。另外：提示词里的每个工具名、查询项、参数名，报告里列一张表，写明在代码里的位置；第 3 项每一处列出改前和改后。
