# harness-repo

自写插件底座的共享契约、插件包文件的校验，以及 Host 对自写插件仓库的 git 操作。它是库，不是插件。

- `src/contracts.ts`：`EffectiveTiming`、`EditStage`、`EditFailure`、`BundlePackage`、`BundlePatchOp`、`CustomPluginManifest`、`HarnessProfile`、`EditRecord`、`SubmitResult` 等类型。设计见 `docs/design-docs/自进化的方案设计/V1-02`–`V1-04`。
- `src/validate.ts`：`parseBundlePackage`、`parsePatch`、`parseManifest`、`parseProfile`。输入文件文本和路径，返回值或 `EditFailure[]`（`stage: "check"`，带行号和列号）。密钥字段的判断复用 `@actspace/cordis-adapter` 的 `findSecretConfigField`。
- `src/git.ts`：`runGit`。不经过 shell 直接执行 `git`，不读用户和系统的 git 配置，提交身份固定为 `ActSpace <harness@actspace.local>`，不执行钩子。Windows 上仅为本次调用启用 `core.longpaths`。Git 无法进入超长工作目录时保留 Git 错误，找不到 `git` 时抛 `GitUnavailableError`。
- `src/repo.ts`：`ensureRepo(dataRoot)` 第一次使用时建 `<dataRoot>/harness/repo/`、`harness/worktrees/`，写 `AGENTS.md`（文本在 `src/templates/agents-md.ts`）和空的 `harness.yml`，做第一次提交。
- `src/agent-config.ts`：`createAgentConfig` 提交 Space Worker 的初始配置和 append guidance；`removeAgentConfig` 提交身份删除带来的配置删除。两者与 `mergeEdit` 共用 main 写锁，按明确路径提交并保留其他 index 内容。自进化服务打开仓库及合并前，受限修复有名册及 Space 协调者成员记录的未跟踪 `context/system.md`，以及身份文件、配置目录都已不存在且全部已跟踪配置均为未暂存删除（` D`）的旧删除；其他脏文件仍阻止合并。
- `src/edits.ts`：`startEdit` 建分支 `edit/<名字>` 和 worktree，记录写在 `<dataRoot>/harness/state/edits/<名字>.json`；可以同时撤销一个已批准的提交、复制内置插件。另有 `readEdit`、`listEdits`、`writeEdit`、`removeEdit`。
- `src/copy-builtin.ts`：`copyBuiltin` 把运行时包 `dist/plugin-sources/<条目 id>/` 的源码原样复制进插件包，写 `manifest.json`（`copiedFrom`、`entry`），在 `patch.yml` 里加 `replace`，在 `harness.yml` 里启用这个包。返回给工具的 `copied` 清单使用 Git 风格的相对路径，在 Windows 上也用 `/`。
- `src/submit.ts`：`commitWorktree` 把 worktree 提交到修改分支，文件里还有冲突标记时不提交；`syncWithMain` 把 `main` 合进修改分支，冲突时列出文件。
- `src/read.ts`：`readRepoAt(dataRoot, ref)` 和 `readWorktree(dir)` 读出 `harness.yml`、启用的插件包和其中被 `patch.yml` 引用的插件，缺文件、格式错都变成 `EditFailure`。
- `src/composition.ts`：`resolveComposition` 按"内置 → 各插件包 `patch.yml` → `overrides`"的顺序生成 Harness 和 Host 两份 Patch；`checkComposition` 应用 Patch 并检查服务提供方、工具重名、契约和能力；`changedEntries`、`classifyEffective` 算出改了哪些条目、什么时候生效。`bundleManifest` 和 `previewArtifact` 给构建和构建前的检查用。
- `src/review.ts`：`buildReview` 生成审批内容：一行一件事的归纳、以已批准的提交为基准的文件 diff（复制来的内置插件和内置源码比）、生效时机、涉及的 Host 能力。
- `src/context-review.ts`：`checkContextFiles` 用登记表的默认文本预览候选文件，可单独传目标 Agent 已批准的 `current` 视图作为检查基线；Agent 的当前条目、用量和默认上限不继承 Host/main 的文件批次。审批文本路径与文件清单一致，未启用包提醒只列本次改动涉及的包。文本摘要按条目及其所属包的前后登记贡献判断，不把未启用文件算作删除；仅调整启用列表或追加顺序造成的文本变化也会列入。
- `src/merge.ts`：`mergeEdit` 把修改压成 `main` 上的一条提交（提交信息五个字段：目的、触发、变更、验证、会话），再删 worktree、分支和记录；`discardEdit` 把 worktree 内容存成 `refs/archive/<名字>-<时间>` 后删除；`history` 列出 `main` 的提交（解析出字段）和归档；种类按实际改动路径判断，`agents/<id>/context/**` 和包的 `context/**` 一样计为上下文，Agent 的 `harness.yml` 配置本身不计种类。

测试：`pnpm --filter @actspace/harness-repo test`。复制相关的测试读运行时包的 `dist/plugin-sources/`，要先构建 `@actspace/runtime`。从开始修改到合并的贯穿测试在 `plugin-manager/src/test/pipeline.test.ts`（构建在那个包里）。
