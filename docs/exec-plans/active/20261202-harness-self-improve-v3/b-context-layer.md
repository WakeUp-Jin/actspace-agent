# B 上下文层（分工计划，Codex xhigh，批 1）

设计：[V3-02](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 全文。调查：research/q2、q3、q5，q1 第二节第 0、2 步（配置的形状）。依赖：A。

## 做什么

1. **登记表的合并（`context-texts`）。** 按 V3-02 第 4、5、6、7 节：
   - 默认文本 → 一个包覆盖 → 各个包按 `harness.yml` 顺序追加，追加之间空一行。覆盖为空：系统提示段表示去掉这一段。
   - 提醒三种：覆盖基于旧版默认文本；用户内容变了，覆盖已停用；目标条目不存在，文件被跳过。
   - 用户文件（全局规则、全局 Skill）的默认文本变了，基于旧内容的覆盖停用；内置文本变了只提醒。
   - 常驻用量：追加算全长，覆盖算新旧长度差，包的 `system.md` 算全长，包带 Skill 的描述算长度。上限默认 8,000 字符，是「上下文文件」插件的配置。
   - 最终文本在登记或上下文文件变化时算好，取值只查表。
2. **引擎的应用步骤（`context-engine`）。** 放在 `ContextEngine.#assemble` 的最后、`freezeContextView` 之前（research/q3「建议的插入点」）。新写一个文件放这一步，`engine.ts` 只加调用。
   - 系统提示段：按段上的条目 id 和变量取最终文本换上去；规则段只换 `content.content`，保留标题；覆盖为空就去掉这一段；没有条目 id 的段原样放过。
   - 各个包的 `system.md`：作为独立的段放在最后（插件层），id `system/bundle/<包名>`，owner 沿用 `actspace.context-system`，这样轨迹不会把它当成动态补充（research/q3 第 7 条）。
   - 工具说明和参数说明：返回新对象替换，登记时的定义被 `deepFreeze`，不能原地改。遍历要处理嵌套 object 和数组的 `items`（research/q2 第 6 条）。
   - 在段的 provenance 里写上被哪个包、用什么方式改过，给上下文面板用（research/q9 第 5 条）。
3. **工具说明的登记（`tool-runtime`）。** 工具登记时自动登记 `tool/<名>/description` 和每个 `tool/<名>/params/<路径>`，注销时撤销。`definitionDigest` 不变。
4. **系统提示段的登记。** 每个段带上条目 id 和变量（A 加的字段）。
   - `prompt/src/core-contributors.ts`：Agent 和 Chat 拆成 `system/core/*` 和 `system/chat/*`；`core/scripting` 改成模板，变量是解释器名，"有没有自带 Python"那一句登记成两个条目。改 id 字符串要同步轨迹标题映射和统计里用到 id 的地方（research/q3 第 7 条）。
   - 会话插件的段：`session-transcript`（`root` 变量）、`side-chat`、`english-learning`、`harness-engineer` 的 `prompt-plugin.ts`。条目只登记标签里面的正文，外面的 `<side-chat …>` 标签留在代码里。
5. **「上下文文件」插件（`context-files`）。** 配置是 `{ bundles: [{ name, artifactId }], alwaysOnLimit }`，从产物目录拼出每个包的 `context/`，解析后交给登记表，卸载时撤回。读到有问题的文件就跳过并记提醒。包带的 Skill 目录交给 Skill 发现，作为新来源。
6. **Skill 和全局规则（`skill`、`context-skills`、`context-rules`、`prompt` 的 `host-context.ts`）。**
   - Skill 发现加一个来源：启用的包的 `context/skills/`，排在项目之后、`<主目录>/skills` 之前（research/q5 第 1 条）。设置页的来源表（`fixed-renderer-skills.ts`）同步加一行的事报告给主会话，由 G 处理。
   - 同名覆盖：包里的 Skill 遮住全局和官方的同名 Skill；`SKILL.md` 的 `base` 要能被读出来（现在的解析会丢掉未知键，research/q5 第 2 条），按整个 `SKILL.md` 算摘要比较。
   - 全局 Skill 和全局规则登记成用户文件，每轮重读时内容变了就更新默认文本。

## 注意

- 把现有的系统提示拆成条目时，正文一个字都不改，只是搬到登记表里。拆完以后现有的请求快照测试必须原样通过；快照要改就是拆错了，停下报告。
- 计划没写到的情况（比如某个段的变量有好几种取值、某处找不到段的 id），不要自己挑一个做法，写进报告交给主会话定。

## 能改

- `packages/context/context-texts/src/`（A 的接口不改，要改就报告）
- `packages/context/context-files/`
- `packages/context/context-engine/src/`，不包括 `conversion.ts`
- `packages/context/{prompt,context-rules,context-skills,context-system,context-tools}/src/`
- `packages/core/tool-runtime/src/` 的工具登记部分（`registry.ts`、`definition.ts` 及新文件），不包括 `output-limits.ts`、`prepared-execution.ts`
- `packages/skill/skill/src/`
- `packages/session/session-transcript/src/prompt.ts`、`packages/side-chat/side-chat/src/prompt.ts`、`packages/english-learning/english-learning/src/prompt.ts`、`packages/harness-evolution/harness-engineer/src/prompt-plugin.ts`
- 轨迹标题映射和统计里引用段 id 的那几行（research/q3 第 7 条列出的文件）
- 以上的测试

## 不做

- 绕过引擎的文本（C）。
- 产物、组合、提交检查（D）。「上下文文件」插件的配置由 D 在组合里生成；这里的测试直接给配置。
- `harness-engineer` 的 `engineer-prompt.ts` 正文（F）。

## 验证

```sh
pnpm --filter @actspace/context-texts test
pnpm --filter @actspace/context-files test
pnpm --filter @actspace/context-engine test
pnpm --filter @actspace/prompt test
pnpm --filter @actspace/tool-runtime test
pnpm --filter @actspace/skill test
pnpm --filter @actspace/context-skills test
pnpm --filter @actspace/context-rules test
```

预期全部通过。新测试至少有：
- 没有上下文文件时，发出的请求和改动前逐字节相同（拿现有的请求快照比）。
- 追加、覆盖、覆盖为空、两个包追加的顺序、规则段只换正文、没登记的段原样放过、包的 `system.md` 排在最后。
- 工具说明和嵌套参数说明被换掉，`definitionDigest` 不变。
- 同样的输入组装两次，结果相同（提示缓存不会每轮失效）。
- 覆盖的 `base` 对不上时有提醒；用户文件变了，覆盖停用、追加保留。
- 常驻用量的算法，包括覆盖改短为负数。
- 包里的 Skill 遮住全局的同名 Skill，但遮不住项目里的。
