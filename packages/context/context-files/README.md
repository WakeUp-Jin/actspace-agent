# @actspace/context-files

Harness 里的「上下文文件」插件，把各个插件包的 `context/` 读进 Host 的文本登记表（`context.texts`，见 [`context-texts`](../context-texts/README.md)）。注入 `context.texts` 和 `actspace.host.session`。

## 配置

```ts
{ bundles: [{ name, artifactId }], residentLimit?: number }
```

默认 `{ bundles: [] }`。每项记包名和构建产物 id，不记机器路径；插件用 `homePath(dataRoot, "harnessArtifacts")` 加产物 id 拼出目录。`bundles` 由 Host 在合成组合时填写（给每个启用的、带 `context/` 的包一项，顺序同 `harness.yml`），应用升级重建产物后跟着更新 id。`residentLimit` 是包贡献的常驻文本上限，单位字符，可在 `harness.yml` 里用 `config` 操作改。`src/validate.ts` 是配置校验器（`configValidator`）：包名要是小写连字符，`artifactId` 要是 `sha256-` 加 64 位十六进制，不允许别的字段。

## 做什么

- `apply` 读每个包产物里的 `context/`：普通文件用 `parseContextTextFile` 解析，路径换成条目 id；`context/skills/<id>/SKILL.md` 按 Skill 格式解析，id 要和目录名一致；Skill 目录里的其他文件不是条目。
- 把结果作为一整批交给 `registerBundles`（带顺序、上限和解析时的提醒），并用 `ctx.effect` 在卸载时撤回。读取只在挂载时做一次，产物文件不可变。
- 有问题的文件（格式错、符号链接、id 对不上）跳过并记一条 `invalid-file` 提醒，不影响别的文件，也不让插件加载失败。
- 每个包的绝对目录记在 `ContextTextBundle.root`，供 Skill 正文和附件定位。包带的 Skill 不放在任何模块级状态里：`@actspace/skill` 的 `packageSkills` 从登记表快照的 `bundles[].skills` 和生效的贡献算出目录，Harness 插件打包后和 Host 各有一份模块副本也看到同一批。

上下文文件变了就是这个插件的配置变了，它在没有对话运行时原地重新加载，和别的「空闲后」生效的插件同一条路，停用包时撤回其全部文件、默认文本恢复。

## 入口与测试

- `src/plugin.ts`（读取和登记）、`validate.ts`、`manifest.ts`、`index.ts`（配置类型和默认值）。
- 测试在 `src/test/`：

```sh
pnpm --filter @actspace/context-files test
pnpm --filter @actspace/context-files typecheck
```
