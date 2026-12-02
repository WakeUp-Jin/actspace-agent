# @actspace/context-texts

Host 共享的文本登记表契约与上下文文件纯函数。服务契约在 `@actspace/shared` 的 `context-texts.ts`，没有 Node 依赖；本包的 `./types` 导出这些类型和 `CONTEXT_TEXTS_SERVICE` 服务键。根入口还导出解析、摘要、路径互转和模板函数。

- `register` 登记默认文本并返回独立的撤销函数。相同 id 可以由不同 Harness 生命周期登记；释放一个登记不撤销其他登记。
- `get` 同步读取已算好的最终模板并填入变量；未知 id 或缺变量抛错。生产插件必须注入登记表，不能在服务缺失时吞错。
- `list` 返回摘要；`entry` 返回默认文本、完整默认文本的摘要、变量、各包贡献、最终模板和提醒。`snapshot` 同时提供常驻用量、原始包输入和全局提醒，供提交检查预览替换或停用包。
- `preview(bundles, options?)` 用同一套视图构建规则返回不可变预览；不会改线上登记、版本或发出订阅通知。
- `registerBundles` 一次登记一个 Harness 的全部包；合并时按 `order` 排序（由 B 实现）；登记与撤销都原子更新，返回独立撤销函数。`subscribe` 在可见内容变化后通知，快照版本单调递增。

普通文件由 `parseContextTextFile` 解析开头的 `mode` / `base`，正文保留原始空白与换行。`SKILL.md` 走现有 Skill 格式，不走普通上下文文件解析器。路径函数接收含 `context/` 的包内 POSIX 路径；`context/system.md` 需要传包名，Skill 旁边的资产不是文本条目。

`contextTextDigest` 计算 sha256 前 12 位，包含完整原文；Skill 不可只对正文算摘要。变量检查将未知变量和省略变量分别返回，省略变量只作提醒；渲染是单次替换，不递归解释变量值中的模板。

当前全局插件提供可用的默认文本登记、取值、生命周期撤销、订阅和只读预览。追加覆盖、常驻上限与提醒计算由 B 包完成；在那之前包输入原样记录，最终模板始终等于默认文本，常驻变化返回零。

```sh
pnpm --filter @actspace/context-texts test
pnpm --filter @actspace/context-texts typecheck
```
