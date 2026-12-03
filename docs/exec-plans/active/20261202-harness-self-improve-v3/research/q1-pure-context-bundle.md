# Q1 纯上下文包（只有 context/、patch.yml 为空）走通流程调研

路径均相对 `packages/harness-evolution/`，除非写了别的前缀。只读调查，未改仓库文件，没有运行测试。

## 一、现状

**一句话：纯上下文包现在不会报错，而是被静默漏掉。** 它能提交、批准、合并、写进 `harness.yml`，但从来没有被构建，也没有进入运行中的 Harness。

1. 读取不报错。
   - `harness-repo/src/read.ts:135` 要求 `package.json` 和 `patch.yml` 两个文件都存在。`patch.yml` 必须有这个文件，内容可以为空。
   - `harness-repo/src/validate.ts:38` 里 `loaded.value ?? []`，空文件解析成 `[]`。`validate.test.ts:157` 对 `harness.yml` 有同样的空文件用例。
   - `read.ts:142-172` 只为 `patch.yml` 里 insert/replace 指向的插件建 `plugins` 表，纯上下文包的 `plugins` 为空 Map。
   - `read.ts:173` 的 `files` 包含 `context/**`。
2. 组合里没有它。
   - `harness-repo/src/composition.ts:147-151` 遍历启用包，只按 `bundle.patch` 的操作生成 ops，空补丁没有任何 op。
   - 因此 `resolved.custom` 为空，`harness`/`host` 两个 Patch 的 operations 也为空（`composition.ts:154-161`）。
3. 检查和构建漏掉它。
   - `plugin-manager/src/edits.ts:874-876` 的 `previewBundles` 只取 `resolved.custom` 里的包，所以返回 `[]`。
   - 检查阶段在 `edits.ts:807` 对 `previewBundles` 的结果逐个做 `checkImports`/`checkTypes`，纯上下文包不会被检查。
   - 构建阶段在 `edits.ts:486` 对同一个结果做 `buildBundle`，纯上下文包没有产物。
   - 所以 `selection.bundles`（`edits.ts:502`）里没有这个包，approved.json 里也没有它的产物 id。
4. 生效时机错。
   - `composition.ts:337-356` 的 `classifyEffective`：`changes` 为空时 `reduce` 初值是 `"next-step"`（`:354`），所以文本改动会被判成「下一步生效」。
   - `edits.ts:555-557` 在 `next-step` 时立刻 `applyInPlace`，不等空闲。但此时 selection 里什么都没变，等于空操作。
   - 之后照常合并并写 `approved`（`edits.ts:559-567`）。结果是合并成功、没有任何运行变化，也没有报错。
5. 审阅内容没有被漏掉，但很粗。
   - `harness-repo/src/review.ts:82-120` 的 `summarize`：新包是「启用插件包 X：描述」（`:88`），已有包只改了 context 是「修改插件包 X」（`:101-104`）。
   - `review.files` 带全部 context 文件的 diff（`review.ts:188-208`）。
   - `review.ts:143-169` 的 `toolChanges`/`reviewChanges` 与上下文无关。所以审批卡不会是空的，只是看不到「追加了哪个条目」。这个要等 V3-03 的审阅改动。
6. 启动加载同样漏掉。
   - `harness-control/src/service.ts:73-82`（`#launchMain`）：只加载 `patch.operations` 里有 `operationBundle(op) === bundle` 的包。
   - `service.ts:159`（`HarnessControl.#editRequest`，应用时用）是同样的过滤。
   - 注意 `plugin-manager` 里没有 `service.ts`，brief 里说的 159 行是 `harness-control/src/service.ts`。
   - 所以纯上下文包的产物既不会被 `loadArtifact` 校验，也不会参与挂载。
7. 启动前的升级重建倒是能覆盖它。
   - `plugin-manager/src/refresh.ts:44-50` 遍历 `selection.bundles`，对 `build.json` 里 hostDigest 不同的包调用 `rebuildFromSource`。
   - 前提是这个包在 `selection.bundles` 里，目前纯上下文包不在。
8. 构建本身能处理纯上下文包，但有两个坑。
   - 能处理：`build.ts:143-197` 的 `buildBundle` 对非 TS 文件原样复制（`:155`），所以 `context/**` 会进产物，同时进 `source/`。
   - 空 `behaviors` 的 manifest 能通过 `cordis-adapter/src/manifest.ts:21-40`（`validateServiceDeclarations` 对空列表是空转）。
   - `publishPluginArtifact` 的 `plugin-artifact.ts:129` 对空行为的循环也是空转。
   - 坑一：`readBundleSources` 和 `checkTypes`（`build.ts:27-30,102-117`）会扫整个包目录里的 `.ts/.js`，包括 `context/skills/**` 里的脚本。skill 带脚本会被当作插件代码做类型检查，并要求导入在共享名单内。
   - 坑二：`plugin-artifact.ts` 的发布步骤对每个 `.js/.mjs` 做 `fixedModule` 改写（拒绝 `require`/`eval`、非字面量动态 import）；`build.ts:170-173` 还会拒绝名单外的裸导入。skill 里的 JS 脚本会让整个包构建失败。
9. 配置从哪来。
   - 内置条目的默认 config 来自 `core/runtime/src/harness/default-harness.ts:71-76,93`（`entryConfig(manifest 默认, host.harnessEntryConfig)`）。
   - `agent-runtime-plugin.ts:135` 每次调用 `builtin()` 都重算一份，但 `harnessEntryConfig` 在 `startup/boot.ts:201` 一次性传入。
   - 仓库侧改 config 的唯一路径是 `patch.yml` 的 `config:` 或 `harness.yml` `overrides` 的 `config:`。
   - 对应 `composition.ts:139-144` 生成 `replace-config` op，`composition/composition/src/patch.ts:21` 应用它。
10. 停用包怎么从组合去掉。
    - `PluginEdits.setBundleEnabled`（`edits.ts:339-366`）开一个 Host 自己的 edit，只改 `harness.yml` 的 `bundles`（`harness-repo/src/profile.ts:8` `setProfileBundle`），不要审批（`approval: null`），走完整提交流程。
    - `read.ts:114` 只读 `profile.bundles` 里的包，停用的包进 `disabledBundles`（`:125`）。
    - `composition.ts:147` 只遍历启用的包。所以「配置由启用包列表算出」天然随开关变化。
    - 「停用所有自定义插件」是 `boot/src/launcher.ts:33`：`customDisabled` 直接选 `builtin` 级别，不带任何 patch。
11. 配置变化后的原地重载已经能用。
    - `composition.ts:244-263` 的 `changedEntries` 会产出 `change: "config"`（`:259`）。
    - `boot/src/harness-mount.ts:78` 的 `keys` 包含 `config`，只要 config 不同该条目就进入 `changes`。
    - 然后 `tree.replace`（`cordis-adapter/src/cordis-tree.ts:190-226`）重新挂载这个条目。失败时回滚到旧行（`:208-221`）。
    - `boot/src/harness-generations.ts:95-114` 的 `replaceInPlace`：代号不变，已持有 lease 的轮次在下一步看到变化。
    - 空闲后：`edits.ts:518-548` 写 `pending` 然后 `harness.onIdle(...)`，对应 `harness-control/src/service.ts:172-191`。用户为 0 就当场入队（`:179,183`）。
    - 应用失败自动换回：`edits.ts:537` 的 `finishPendingEdit(... restore: ...)`，合并失败时的 `#restoreApproved`（`edits.ts:836`，调用在 `:563`）。

## 二、要改的点（按流程顺序）

0. 新增内置条目「上下文文件」（建议 id `context-files`）。
   - 加进 `core/runtime/src/plugin-catalog.ts` 的 `PLUGIN_CATALOG`（`loaders: ["harness"]`，不含工具）。
   - 因为没有工具，`effectiveTimingOf`（`core/runtime/src/harness/plugin-edits-host.ts:25-33`）会自动把它算进 `kernelEntries`，`classifyEffective` 对它的任何变化给「idle / 内核插件」（`composition.ts:348`）。不用再改时机分类。
   - 默认 config 写在 manifest 里，如 `{ bundles: [] }`。
1. 读取（`harness-repo/src/read.ts`）。
   - 可选：把 `patch.yml` 缺失视作空补丁（`:135`），省得 Agent 建一个空文件。如不改，`plugin_edit_start` 的说明和模板要写明「patch.yml 留空」。
   - 给 `BundleContent` 加一个 `hasContext`（`files.some(f => f.startsWith("context/"))`）和 `contextFiles` 列表，供后面使用。
2. 组合（`harness-repo/src/composition.ts` `resolveComposition`）：由 Host 填配置。
   - 在 `:147-152` 的包循环里，对每个带 `context/` 的启用包收一项，顺序同 `harness.yml`。
   - 循环后追加一个 `replace-config` op：`{ kind: "replace-config", target: "context-files", config: { bundles: [{ name, … }] } }`，要求 `harnessIds.has("context-files")`。
   - 没有任何包带 context 时不加 op，保持与现在完全一致，避免动到已有包的指标/摘要。
   - op id 不能用 `<包名>#n`，否则会被 `operationBundle`（`harness-control/src/startup.ts:4-8`）当成一个包。建议用保留前缀（如 `context-files#host`，且 `operationBundle` 对它返回 `undefined`，同 `profile`）。
   - 把它放在 `harness.yml` overrides 之前还是之后要定：`:152` 之后追加就能覆盖用户的同目标 override；或者在 `apply` 里禁止 override 指向 `context-files`。
   - 配置里放什么（二选一，需拍板）：
     - A. 绝对路径 `join(artifact.root, "context")`：`artifacts` 已经按包传入（`:117-120`）。
     - B. `{ name, artifactId }`，由插件通过 Host 端口拿 `harnessArtifacts` 根目录自己拼：approved.json 里不存机器路径，也方便下面的重映射。
3. 检查（`plugin-manager/src/edits.ts` `#check`，`:800-818`）。
   - `previewBundles`（`:874`）改成「`resolved.custom` 里的包 ∪ 带 `context/` 的启用包」。要从 `checked.repo.bundles` 取，因此签名要多收一个 `RepoContent`，`:486` 和 `:807` 两处调用都要传。
   - 检查阶段无产物，`composition.ts:119` 用 `previewArtifact`（root 为 `""`，id 为 `preview:<包>`），所以此时 config 里的路径/id 是占位。
   - 新增上下文文件检查（V3-03 §2）：放在 `:807` 循环之后、`checkComposition` 之前，新增一条失败路径，需要拿到登记表的条目 id 列表（Host 从运行中的 Harness 取快照，这是新能力）。
   - 同步处理 skill 脚本（见现状 8 的两个坑）：`context/skills/**` 下的 `.ts/.js` 要从 `readBundleSources`/`checkTypes`/`buildBundle` 的扫描里排除，或者在检查里明确报「skill 目录里不能放脚本」。
4. 变化检测与时机（`#prepare`，`edits.ts:462-470`）。
   - 因为检查用占位产物，而运行中的 config 带真实路径/id，`changedEntries`（`composition.ts:247-263`）对 `context-files` 会永远报 `config` 变化。
   - 后果：改一个无关的工具插件，也会被判成「空闲后」，而不是「下一步」。
   - `settleArtifactChanges`（`composition.ts:311-318`）现在只过滤 `change === "artifact"`。要给 `context-files` 的 `config` 变化加同样的过滤：只有 `touched.profile` 为真，或被触碰的包带 `context/`（改动前或后）才保留。
   - 另一种做法是让检查阶段的 config 不依赖产物（用 git tree hash 当身份）；但仍要在构建阶段（`:491`）换成真路径。
   - 过滤之后，纯上下文改动会产出 `change: "config"` → `classifyEffective` 给 `idle`。这就是 V3-03 §8 里「上下文文件有变化时是空闲后」的实现，不用改 `classifyEffective` 本身。
5. 构建（`#build`，`edits.ts:481-508`）。
   - `:486` 改用同一个扩展后的包集合，让纯上下文包也 `buildBundle`，`built` 里就有它，`selection.bundles`（`:502`）自然带上它的产物 id。
   - `:491` 的 `resolveComposition` 传入 `artifacts: built`，config 里就是真实路径/id。
   - `:504` 的 `harnessPatch` 因此含 `context-files` 的 `replace-config`，会随 `selection` 写入 `pending`/`approved`。
6. 审批展示（`harness-repo/src/review.ts`）。
   - `summarize`（`:82-120`）要给上下文改动单独一句（追加/覆盖哪个条目），否则只显示「修改插件包 X」。
   - `review.ts:57-60` 的 `involved` 只用于 Host 能力，不需要改。
   - `PluginEditReview` 的类型改动（`shared/runtime-v2/permission.ts`）在 V3-03 §8 已列。
7. 生效（`#tail`，`edits.ts:511-575`）：无需改。
   - 因为第 4 步让它判成 `idle`，走 `:518-548` 的「写 pending → `onIdle` → 空闲时 `apply`」。
   - `harnessPatch` 里的 `replace-config` 会让 `harness-mount.ts:78` 的 `keys` 变化，只重挂 `context-files` 一个条目（及依赖它的条目）。
   - 失败回退：`edits.ts:537` 之后的 `finishPendingEdit`。
8. 合并（`edits.ts:559-567`）：无需改。
   - `#mergeLabel`（`:820-834`）按 `review.files` 里的 `bundles/<名>/` 取包名，纯上下文包也能取到。
9. 重启后的启动加载（`harness-control/src/service.ts`）。
   - `:73-82` 的 `if (selection && patch)` 和 `for … of Object.entries(selection.bundles)`：`context-files` 的 op 不属于任何包，所以纯上下文包仍然不会被 `loadArtifact`。
   - 若 config 只存路径，缺的是产物完整性校验（`loadArtifact` 的校验被跳过）。建议在这里对「selection.bundles 里没有 op 的包」也 `loadArtifact` 一次，失败时记 `skipped` 并从 `context-files` config 里去掉该包，不能让整个 Harness 退到内置。
   - `:159` `#editRequest` 同理。
   - `:95-101` 的 `findCulprit`：`context-files` 挂载失败时，`remaining` 里是别的自写包，`findCulprit` 会落到「最后一个包」（`startup.ts:76`）去，误判。要让它认得 `context-files` 条目，或者先退回「去掉 context-files op 再试」。
10. 升级后重建（`refresh.ts:72-80` `remapSelection`）。
    - `remapArtifacts`（`harness-control/src/startup.ts:80-89`）只改 `replace`/`insert` 的产物 id。
    - 选项 A（绝对路径）：重建后路径不更新，仍指向旧产物目录（没有产物回收，旧目录还在，内容相同），可以工作但是是陈旧的。
    - 选项 B：给 `remapArtifacts` 加一个 `replace-config` 分支，按旧→新 id 重写 config。
11. 评估（被动修改）：`core/runtime/src/harness/plugin-edits-host.ts:64-67` 写候选 selection 文件时，`artifactIds` 只留当前组合里条目用到的产物，纯上下文产物会被丢掉。评估容器因此读不到 context 文件。V3-03 §9 已列「评估里的位置」，这里确认这个点会漏。
12. 检查展示（`plugin-manager/src/inspect.ts:106-130`）：纯上下文包显示成一个 `plugins: []` 的分组，不会崩，但看不出它在生效；要补「上下文文件」一栏（V3-03 §7.1）。

## 三、可照抄的先例

- Host 给内置条目填 config：只有一个先例，而且是静态的。
  - `default-harness.ts:71-76,93` + `agent-host-port.ts:68` + `boot.ts:201`，桌面端来自 `apps/desktop/src/main/plugins/plugin-switches.ts:37-51` 的 `resolvePluginSettings`，在 `apps/desktop/src/main/index.ts:259` 作为 `pluginConfig` 传入。
  - 注释明确写着「进程内固定，改了重启后生效」（`plugin-switches.ts:37-39`）。
  - 它不依赖仓库状态，没有「配置变了就原地重载」。这条路不能直接照抄，而且 `builtin()` 里没有仓库状态可用，所以第 2 步要放在 `resolveComposition` 里，而不是 `harnessEntryConfig`。
- 仓库里写 config 的先例：`patch.yml`/`harness.yml` 的 `config:` → `replace-config`（`composition.ts:139-144`），审阅一句「修改 X 的配置」（`review.ts:130`），`changedEntries` 的 `config`（`composition.ts:259`，测试 `harness-repo/src/test/composition.test.ts:131`）。这是「配置变了 → 原地重载」的完整链路，纯上下文的 op 照它生成即可。
- 「Host 根据仓库状态自动生成某个条目 config」：没有先例。
  - 最近的是 `setBundleEnabled`（`edits.ts:339`）：Host 自己开 edit、改 `harness.yml`、免审批提交，可以参考它如何走同一条提交流程。
  - `toolTransportPatches`（`core/runtime/src/profiles/composition.ts:66-71`）是 Host 从组合推出传输层开关，也不生成条目 config。
- 原地重载只有 config 变化时的行为：已核实。
  - 只重挂变化的条目（`harness-mount.ts:78-82` 的 `keys`），代号不变，失败回滚（`cordis-tree.ts:208-221`），`replaceInPlace` 失败抛 `PREPARE_FAILED`（`harness-generations.ts:100-102`）。
  - 该条目只在 `onIdle` 时机重载，是因为 `classifyEffective` 对内核条目给 `idle`（`composition.ts:348`），不是 `replaceInPlace` 自己等空闲。直接调 `applyInPlace` 是立刻重载（`edits.ts:556`）。
- 停用包：现有开关链路已足够（`edits.ts:339`、`profile.ts:8`、`read.ts:114`、`composition.ts:147`），配置由启用包列表生成，天然随开关变化。

## 四、没查清的

- 没有运行测试，也没有实际跑一个纯上下文包的端到端流程。以上「静默漏掉」是读代码得出的结论，`patch.yml` 空文件能解析是由 `validate.ts:38` 和 `validate.test.ts:157` 间接确认的（后者测的是 `harness.yml`）。
- `validatePluginManifest` 对「behaviors 为空的 manifest」，我没找到现成测试，是从 `manifest.ts:21-52` 推出能通过的。
- `harness-mount.ts` 的 `prepareMount` 对「条目的 config 变了但产物没变」是否也会重新 import 模块，我只看了 `keys` 的比较（`:78`）和 `tree.replace`，没有跑。
- config 选 A 还是 B（见第二节第 2 步）没定。B 需要插件能拿到产物根目录，我没确认内置插件能不能通过现有 Host 端口拿到 `harnessArtifacts`（`homePath(dataRoot, "harnessArtifacts")`，`agent-runtime-plugin.ts:127`）。
- 没有找到产物回收（GC）代码，所以旧产物目录会一直在；若以后加 GC，选项 A 的陈旧路径会变成空目录。
- 评估容器如何拿到 context 文件（`writeEvaluationVersions`）没有深入，只确认了 `artifactIds` 会漏。
- `harness_inspect` 的 `context` 查询项、登记表快照（Host 从运行中的 Harness 取）完全是新能力，没有先例可查。
