# @actspace/context-texts

Host 的全局插件，提供文本登记表 `context.texts`。每一段发给模型的文本都是一个条目：各包登记默认文本，插件包的上下文文件对条目追加或覆盖，使用方按 id 取最终文本。条目分类、id、文件格式和合并规则见 [V3-02](../../../docs/design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)；引擎怎么用见[上下文管理引擎设计](../../../docs/design-docs/上下文管理引擎设计/agent-context-engine.md)「文本登记表和应用步骤」。

服务契约类型在 `@actspace/shared` 的 `context-texts.ts`（浏览器也能用，没有 Node 依赖）；本包的 `./types` 重新导出这些类型和服务键 `CONTEXT_TEXTS_SERVICE`，根入口还导出解析、摘要、路径互转和模板函数。

## 服务能力

- `register(entry)`：登记默认文本，返回撤销函数。相同 id 可以由不同 Harness 生命周期登记，最后登记的有效；释放一个只撤销它自己那一次。
- `registerBundles(bundles, { residentLimit?, warnings? })`：一次登记一个 Harness 的全部包（由 `context-files` 调用），登记和撤销都原子更新，返回撤销函数。合并时按 `order`（包在 `harness.yml` 里的位置）排序。
- `get(id, variables?)`：同步取最终文本并填入变量，只查已算好的表。未知 id、缺变量抛错；生产插件必须注入登记表，拿不到就是挂载失败，不能吞错退回默认值。
- `list(prefix?)`、`entry(id)`：条目摘要和详情。详情含默认文本、默认文本摘要（写覆盖时的 `base`）、变量、各包的追加和覆盖（带是否有效）、最终文本和提醒。
- `snapshot()`：常驻用量（已用、上限）、全部条目、各包的原始输入、提醒；快照版本单调递增。`subscribe` 在可见内容变化后通知。
- `preview(bundles, options?)`：用同一套合并逻辑得到只读视图，不改线上登记、版本，不发通知。提交检查用它预览一次修改的结果。

Host 的表中心端口 `ContextTextsHostPort.view(harnessId)` 提供指定 Harness 的一次性只读快照，按与其线上表相同的归属合并默认文本和上下文文件，不持有登记或订阅。`harness_inspect` 先检查目标 Harness 是否加载，再按会话的 Agent 归属读取该视图；未加载时明确说明原因，不用 Host 的 `main` 视图代替。

## 合并规则

默认文本 → 一个覆盖（没有就用默认）→ 各包的追加按顺序接在后面，每条之间空一行。同一条目被两个包覆盖，后到的无效并给 `replace-conflict` 提醒；覆盖的 `base` 和默认文本摘要对不上给 `stale-base`；用户文件（全局规则、全局 Skill）变了，基于旧内容的覆盖停用并给 `user-content-changed`；用了没声明的变量，这个文件无效；目标条目不存在，跳过这个文件。常驻文本（追加的长度、覆盖的长度差、包的 `context/system.md`、包带 Skill 的描述）合计超过上限给 `resident-limit` 提醒，默认上限 `DEFAULT_CONTEXT_RESIDENT_LIMIT`（8,000 字符）。包带的 Skill 是整个目录的替换或新增，没有追加。

## 文件和模板函数

- `parseContextTextFile` 解析开头的 `mode`（`append` / `replace`）和 `base`，正文原样保留。`SKILL.md` 走现有 Skill 格式，不走它。
- `contextFilePathToEntryId` / `contextEntryIdToFilePath` 在包内路径（含 `context/`）和条目 id 之间互转；`context/system.md` 要传包名，对应 `system/bundle/<包名>`；Skill 旁边的参考文件和脚本不是条目。`isContextTextId` 是 id 的语法检查。
- `contextTextDigest` 取 sha256 前 12 位，对完整原文算，不裁剪、不改换行；Skill 对整个 `SKILL.md` 算。
- `checkContextTemplateVariables` 返回未声明的变量和被省略的变量（省略只作提醒）；`renderContextTemplate` 一次替换 `{{名字}}`，不递归解释变量值里的模板。

## 入口与测试

- `src/registry.ts`（登记表和合并）、`files.ts`、`templates.ts`、`plugin.ts`（提供服务）。
- 测试在 `src/test/`：

```sh
pnpm --filter @actspace/context-texts test
pnpm --filter @actspace/context-texts typecheck
```
