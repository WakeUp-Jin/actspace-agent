# harness-repo

自写插件底座的共享契约、插件包文件的校验，以及 Host 对自写插件仓库的 git 操作。它是库，不是插件。

- `src/contracts.ts`：`EffectiveTiming`、`EditStage`、`EditFailure`、`BundlePackage`、`BundlePatchOp`、`CustomPluginManifest`、`HarnessProfile`、`EditRecord`、`SubmitResult` 等类型。设计见 `docs/design-docs/自进化的方案设计/V1-02`–`V1-04`。
- `src/validate.ts`：`parseBundlePackage`、`parsePatch`、`parseManifest`、`parseProfile`。输入文件文本和路径，返回值或 `EditFailure[]`（`stage: "check"`，带行号和列号）。密钥字段的判断复用 `@actspace/cordis-adapter` 的 `findSecretConfigField`。
- `src/git.ts`：`runGit`。不经过 shell 直接执行 `git`，不读用户和系统的 git 配置，提交身份固定为 `ActSpace <harness@actspace.local>`，不执行钩子。Windows 上仅为本次调用启用 `core.longpaths`。Git 无法进入超长工作目录时保留 Git 错误，找不到 `git` 时抛 `GitUnavailableError`。
- `src/repo.ts`：`ensureRepo(dataRoot)` 第一次使用时建 `<dataRoot>/harness/repo/`、`harness/worktrees/`，写 `AGENTS.md`（文本在 `src/templates/agents-md.ts`）和空的 `harness.yml`，做第一次提交。初始化和升级通过临时索引保留其他暂存内容及 `scripts/check.sh` 的可执行位。内部仓库固定 `core.autocrlf=false`，Windows 上已有仓库缺少本地设置时自动补齐，避免普通 Git 与 Host 对换行的处理不一致。
- `src/agent-config.ts`：`createAgentConfig` 提交 Space Worker 的初始配置和 append guidance；`removeAgentConfig` 提交身份删除带来的配置删除。两者与 `mergeEdit` 共用 main 写锁，按明确路径提交并保留其他 index 内容。自进化服务打开仓库及合并前，受限修复有名册及 Space 协调者成员记录的未跟踪 `context/system.md`，以及身份文件、配置目录都已不存在且全部已跟踪配置均为未暂存删除（` D`）的旧删除；其他脏文件仍阻止合并。
- `src/edits.ts` 的 `registerEdit` 只登记修改，`editHead` 核对分支、worktree 和提交，`copyEditFiles` 复制内置插件或公共插件包。设置页用 `startEdit` 同时建分支和 worktree。第 2 版记录在 `harness/state/edits/<名字>.json`，第 1 版记录移到 `harness/state/edits-v1/`。
- `src/main-head.ts` 管理仓库写锁。底座写入 `main` 后记下提交号，申请、试合和批准前核对提交号和检出目录。
- `src/trial.ts` 用 Git 2.38 以上的 `merge-tree` 试合 `main` 和申请时的提交。检查和构建使用独立的临时检出目录。
- `src/copy-builtin.ts`：`copyBuiltin` 把运行时包 `dist/plugin-sources/<条目 id>/` 的源码原样复制进插件包，写 `manifest.json`（`copiedFrom`、`entry`），在 `patch.yml` 里加 `replace`，在 `harness.yml` 里启用这个包。返回给工具的 `copied` 清单使用 Git 风格的相对路径，在 Windows 上也用 `/`。
- `src/submit.ts` 提供底层操作。设置页用 `commitWorktree` 提交开关变化。工程师调用 `plugin_edit_submit` 时，底座不会调用 `commitWorktree` 或 `syncWithMain`。
- `src/read.ts`：`readRepoAt(dataRoot, ref)` 和 `readWorktree(dir)` 读出 `harness.yml`、启用的插件包和其中被 `patch.yml` 引用的插件，缺文件、格式错都变成 `EditFailure`。
- `src/composition.ts`：`resolveComposition` 按"内置 → 各插件包 `patch.yml` → `overrides`"的顺序生成 Harness 和 Host 两份 Patch；`checkComposition` 应用 Patch 并检查服务提供方、工具重名、契约和能力；`changedEntries`、`classifyEffective` 算出改了哪些条目、什么时候生效。`bundleManifest` 和 `previewArtifact` 给构建和构建前的检查用。
- `src/review.ts`：`buildReview` 生成审批内容：一行一件事的归纳、以已批准的提交为基准的文件 diff（复制来的内置插件和内置源码比）、生效时机、涉及的 Host 能力。
- `src/context-review.ts`：`checkContextFiles` 用登记表的默认文本预览候选文件，可单独传目标 Agent 已批准的 `current` 视图作为检查基线；Agent 的当前条目、用量和默认上限不继承 Host/main 的文件批次。审批文本路径与文件清单一致，未启用包提醒只列本次改动涉及的包。文本摘要按条目及其所属包的前后登记贡献判断，不把未启用文件算作删除；仅调整启用列表或追加顺序造成的文本变化也会列入。
- `src/merge.ts` 的 `mergeEdit` 用已检查的树创建合并提交，父提交依次是原来的 `main` 和 `submittedCommit`。`discardEdit` 给拒绝或放弃的修改追加收尾提交，保存到 `refs/archive/<名字>-<时间>`。生效流程在移动 `main` 前写入 `harness/state/edits/<修改键>.apply.json`，由 `plugin-manager` 完成批准写盘、名册创建和收尾。中断后用 `resumeMerge` 核对原合并提交，已经合并过的由管理器核对运行实例后继续，已重新加载旧选择时按原时机切换。上线后有新提交或草稿时，`snapshotAfterSubmit` 保存到 `refs/snapshots/<修改键>-<合并提交号>`，不进入历史。归档和快照都用临时索引收取工作目录内容，第一父提交是分支头，暂存区独有的版本保存在第二父提交。重试时核对分支头、暂存区和工作目录，有变化时保留原快照并追加带序号的引用。通知列出全部引用。快照成功后才由 `cleanupEdit` 移除 worktree、分支和记录。`history` 读取第一父链和归档引用。种类按实际改动路径判断，`agents/<id>/context/**` 和包的 `context/**` 都计为上下文，Agent 的 `harness.yml` 配置本身不计种类。

测试：`pnpm --filter @actspace/harness-repo test`。复制相关的测试读运行时包的 `dist/plugin-sources/`，要先构建 `@actspace/runtime`。从开始修改到合并的贯穿测试在 `plugin-manager/src/test/pipeline.test.ts`（构建在那个包里）。
