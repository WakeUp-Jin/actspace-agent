# I 同步说明文档（分工计划，Sonnet，批 2）

设计：[V3-02](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 第 9 节（要同步的文档表）。依赖：B、C、D、E 都已合进本地分支。

## 做什么

按 V3-02 第 9 节的表，把做出来的行为写进现有文档。写之前先读对应的代码，文档写代码实际的样子；发现代码和设计不符，报告给主会话，不在文档里迁就。

1. `docs/design-docs/上下文管理引擎设计/agent-context-engine.md`：加文本登记表和应用步骤一节（放在哪一步、系统提示段和工具说明怎么换、没登记的段原样放过）。
2. `packages/context/README.md`：包表加 `context-texts`、`context-files` 两行；加一条规则"所有发给模型的文本都要登记成文本条目"。
3. `docs/design-docs/自进化的方案设计/V1-02-*.md`（插件包结构）：包里可以有 `context/`，可以只有 `context/`。
4. `docs/design-docs/自进化的方案设计/V1-04-*.md`（工具）：`harness_inspect` 第六个查询项 `context`；`plugin_edit_submit` 的 `replay`。
5. `packages/harness-evolution/README.md`、`packages/skill/README.md`：相应的一两句（纯上下文包；包带 Skill 这个来源）。

写法照 `docs/` 现有文档：中文、平实、具体，不写"本节将介绍"这类话。

## 能改

只有上面列出的五处文件。

## 不做

- V3 的三份设计文档（主会话维护）。
- `actspace-docs`（F）。

## 验证

```sh
pnpm check:docs
pnpm check:current-docs
```

预期全部通过。
