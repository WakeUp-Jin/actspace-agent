# Q5 Skill 发现与全局规则（只读调查）

## 1. Skill 发现
- 入口 `discoverSkills(options)`：packages/skill/skill/src/discovery.ts:22。选项 `SkillDiscoveryOptions`（:13-20）：workspaceRoot、dataRoot?、homeDir?、roots?、officialRoot?、disabled?。
- 扫描顺序（:25-33，按 push 顺序）及来源 id：
  1. 项目 `<workspace>/.actspace/skills`、`.agents/skills`、`.claude/skills`，source 就是这三个相对路径串（DEFAULT_SKILL_ROOTS :11）
  2. `<dataRoot>/skills`（homePath(dataRoot,"skills")），source = `actspace-home`（:9、:27）。设置页安装的 Skill 也落在这里
  3. `<homeDir>/.agents/skills` = `agents-user`；`<homeDir>/.claude/skills` = `claude-user`（:30-31）
  4. 官方 Skill，source = `actspace-official@<version>`（:33）
- 同名谁赢：先扫到的赢。`SkillCatalog.add` 遇到已有 id 直接 return（catalog.ts:15-18）。所以项目 > actspace-home > agents-user > claude-user > 官方。"包 Skill 排在项目之后、全局之前"= 在 :25 和 :26 之间插入一个来源即可。
- 递归 `scanRoot`（:38-50）：深度 ≤6、单次扫描文件数 <512（`state.files` 每个 root 单独计数）、只认文件名 `SKILL.md`。
- disabled 过滤发生在全部扫完之后（:35），按 id 或 name 匹配。注意：先 add 再过滤，所以被禁用的高优先级同名 Skill 仍会挡住低优先级的（影子效应）。
- Skill 进上下文：
  - 目录：`createSkillCatalogContributor`（packages/context/prompt/src/skills/contributor.ts:5-19），`catalog.toPromptCatalog()` 给出 id/name/description/location/source（catalog.ts:22-24），每请求常驻；provenance 带 skillDigests（:16）。
  - 选中正文：`createSelectedSkillContributor`（:21-41），按 `selectedSkillIds` 逐个 `readFile(skill.path)`，截 64KB，每次解析时现读磁盘（:35-36）。找不到 id 则抛错（:34）。
  - 接入 context：packages/context/context-skills/src/source.ts:5-10，只是把 `core/skills-catalog` / `core/selected-skills` 两个 contributor 转成 ContextSource；目录来自 `options.prompt.resolveForTurn(...)`（packages/context/prompt/src/context-source-support.ts:22）。
- 谁调用、是否每轮重扫：
  - `prepareRuntimePromptSource`（host-context.ts:55-70）里并行调 `discoverSkills({workspaceRoot, dataRoot, homeDir, disabled})`（:60），**没有传 roots/officialRoot**。
  - 经 `SystemPromptService.resolveForTurn(workspaceRoot, turnId, chat)`（plugin.ts:44-56）：缓存键 = workspace+turnId+chat，所以**每个 Turn 重扫一次**，同一 Turn 内复用；缓存最多 256 条，插件卸载时清空（:58）。无文件监听。
  - chat 模式只走 `prepareUserPromptSource`（host-context.ts:73-77），skills 为空目录，不扫 Skill。
  - Desktop 宿主：apps/desktop/src/main/runtime-v2/desktop-host-adapter.ts:142-143；`disabledSkillIds` 来自 settings（apps/desktop/src/main/index.ts:266）。CLI：apps/cli/src/runtime-v2/host-adapter.ts:58、host.ts:31（见第 5 节）。
- 最自然的改法：在 `SkillDiscoveryOptions` 加 `packageSkillRoots?: readonly {root: string; source: string}[]`（或 `packageRoots`），在 discovery.ts:25 与 :26 之间 push，source 例如 `plugin:<pluginId>`。`PrepareRuntimePromptSourceOptions`（host-context.ts:25-30）加同名可选项并透传（:60）。选项由宿主 adapter（desktop-host-adapter.ts:143、cli host-adapter.ts:58、host.ts:31）在 `resolveSource` 回调里算出"当前启用的自写插件包的 context/skills 目录"传入；因为 resolveSource 每 Turn 调用，启用/停用立即生效，不需要缓存失效逻辑。

## 2. SKILL.md frontmatter 解析
- 有两份几乎一样的手写解析器（没有 YAML 库）：
  - 运行时 `parseSkill`：discovery.ts:52-68
  - 设置页 `readSkill`：apps/desktop/src/main/runtime-v2/fixed-renderer-skills.ts:108-123（两处都要改/保持一致）
- 规则：正则 `^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$`（discovery.ts:54）；每行按第一个 `:` 拆成 key/value，去首尾引号，放进 Map（:57-61）；只取 id/name/description，**未知键（含 `base`）被静默忽略**，不报错也不保留（因此 base 不会出现在 SkillRecord；要读 base 得扩展 SkillRecord 或另读文件）。
- 约束：id = `id ?? name ?? 目录名`，正则 `^[a-z0-9][a-z0-9-]{0,63}$`；description 非空且 ≤1024 字符（discovery.ts:62-65）。不合格直接返回 null（静默跳过，运行时无警告；设置页同样 null）。没有 frontmatter 也是 null。
- 注意 `contentDigest`（:67）= **frontmatter 之后正文**（match[2]）的 sha256 完整 64 位 hex，不是整个 SKILL.md。设计文档写的 `base` 是"原 SKILL.md 的 sha256 前 12 位"，两者口径不一致：二选一——(a) base 直接取 contentDigest 前 12 位（正文摘要，加 base 行不影响，因为 base 在被覆盖方的 frontmatter 里，而原件是另一份文件，不冲突）；(b) 另算整文件摘要。建议 (a)，复用现成字段，且 provenance.skillDigests 已含它。

## 3. 全局规则
- 路径：`globalCandidates`（host-context.ts:83-88）：`homePath(dataRoot,"rules")` = `<dataRoot>/AGENTS.md`（home-layout.ts:20），id `host/user-instructions`；`<homeDir>/.agents/AGENTS.md`，id `host/shared-user-instructions`。homeDir 默认 `os.homedir()`（:56、:73）。
- 读取 `readRuleChain`（:118-159）：open + fstat，不是普通文件或 size=0 跳过；总链上限 64KB（:42），超限只记 notice 并停止后面的；去掉空白后为空或与已读内容完全相同的（`seen`）跳过——所以两份全局文件内容相同时只留第一份；工作区规则还会过滤掉与全局相同的内容（:62-63）。
- contentDigest：`sha256(content)` 完整 hex，对整个文件原文（含空白，未 trim）（:152、:163）。类型 :8-14。
- 每轮重读：是。同 Skill，经 resolveForTurn，每 Turn 读一次；无监听。chat 模式只读全局两份（:73-77）。
- 文件不存在：ENOENT/ENOTDIR 被吞掉（:154、:164），该 id **根本不出现在 instructions 里**（空文件同理）；其它错误进 warnings，resolveForTurn 遇到 warnings 会让 Turn 失败（plugin.ts:49）。这与设计文档"不存在时默认文本为空、可追加不可覆盖"一致，但实现要在"应用追加/覆盖"那一层处理"该 id 缺席"的情况（追加 = 以空文本为底新建条目）。
- 另：`instructions` 用 `isGlobalInstructionId`（:45）区分全局。覆盖停用检测可直接比 base 与 `contentDigest`（用户全局文件的摘要现成）。

## 4. 设置页安装/删除 Skill 是否触发重扫
- IPC：apps/desktop/src/main/runtime-v2/fixed-renderer-ipc.ts:642（list）、:648-651（install：选目录对话框 → `installFixedRendererSkill`）、:653（uninstall）。实现 fixed-renderer-skills.ts:54-79：install 是 `cp` 目录到 `<dataRoot>/skills/<目录名>`（errorOnExist），uninstall 是 `rm -rf`，只允许 `<dataRoot>/skills` 内。
- 设置页列表 `listFixedRendererSkills`（:17-52）自己扫一遍七个来源（**独立于 discoverSkills**，硬编码来源表 :23-31，用 `shadowed` 标记同名被盖）；它是现读磁盘，没有缓存。
- 安装/删除本身不通知 runtime，也不需要：下一个 Turn 的 resolveForTurn 会重扫（见 1）。当前 Turn 已在跑则下个 Turn 才生效。
- 若加包来源：设置页列表的 roots 表（:23-31）要同步加入，否则设置页看不到包 Skill 或判断不出被包覆盖（"覆盖停用"提醒也可在这里展示）。

## 5. 评估 / CLI
- apps/cli/src/runtime-v2/run.ts:24 `resolveRuntimeDataRoot(options.dataDir, io.env)`：data-root.ts:5-7，`--data-dir` > `ACTSPACE_HOME` > `~/.actspace`。dataRoot 传给 bootCli（run.ts:36）→ host-adapter.ts:58 / host.ts:31。
- **CLI 不传 homeDir**，所以 `prepareRuntimePromptSource` 的 homeDir 用容器进程的 `os.homedir()`；也不传 disabledSkillIds。
- 因此评估容器内读取位置：
  - 全局规则 1：`<data-dir>/AGENTS.md`
  - 全局规则 2：`<容器 HOME>/.agents/AGENTS.md`（不受 --data-dir 影响）
  - 全局 Skill：`<data-dir>/skills/<id>/SKILL.md`（actspace-home），另有 `<容器 HOME>/.agents/skills`、`<容器 HOME>/.claude/skills`
  - 官方 Skill：随包 `officialSkillsRoot`
- 复制建议：用户的 `<主目录>/AGENTS.md` → `<data-dir>/AGENTS.md`；`<主目录>/skills/*` → `<data-dir>/skills/`；`~/.agents/AGENTS.md`、`~/.agents/skills`、`~/.claude/skills` 要么复制到容器 HOME 下同名路径（需容器 HOME 可控，如设 HOME=env），要么合并进 data-dir（会改变 shared-user-instructions 的 id/来源，不建议）。可选：给 CLI 加 `--home-dir`/用 `HOME` 环境变量。
- 评估时包 Skill 来源也要让 CLI 的 resolveSource 能算出（见建议 1）；CLI 目前启动用 `launchApprovedReadOnly`（host-adapter.ts:19）加载已批准的插件包，包 Skill 目录应从同一批已加载包导出。

## 建议的改法
1. discovery.ts 加 `packageSkillRoots` 选项，插在项目与 actspace-home 之间（source 用 `package:<id>`）；host-context.ts 透传；三个宿主 adapter（desktop-host-adapter.ts:143、cli host-adapter.ts:58、cli host.ts:31）在 resolveSource 里提供启用包的 `context/skills` 目录。每 Turn 重算，无需新缓存。
2. SkillRecord 增加可选 `base?: string`，两处 frontmatter 解析（discovery.ts / fixed-renderer-skills.ts）都读 `base`；统一抽成 skill 包导出的一个解析函数，消除两份重复。
3. 覆盖停用：在 discoverSkills 之后（或 catalog 构建时）对来自包的 Skill，若 base 存在且 ≠ 被覆盖的原 Skill 的 `contentDigest.slice(0,12)` 则跳过该包 Skill 并产出提醒（需要在 catalog.add 前先找到"原件"，即先扫全局/官方再决定；可把包来源改成后置：先按序扫，再对包 Skill 单独做 base 校验并用它替换同 id 记录）。注意 catalog 是"先到先得"，包排在全局前，所以"包 > 全局"天然成立，校验需要额外读一次被盖的原件摘要。
4. 全局规则覆盖/追加放在 prepareRuntimePromptSource 之后的"应用"层，基于 `RuntimeInstructionSource.contentDigest` 比对 base；文件缺席（instructions 里没有该 id）按空文本处理。
5. 评估容器：把用户 `<主目录>/AGENTS.md`、`skills/` 复制到 `<data-dir>/`，`~/.agents/*`、`~/.claude/skills` 复制到容器 HOME；或给 CLI 增加 homeDir 注入。
6. 设置页 roots 表同步加包来源（可选，用于展示"被包覆盖"）。

## 没查清的
- "启用的自写插件包"的运行时清单/目录从哪里取（已批准包的加载器在 `launchApprovedReadOnly` 一带），本次未深入；包的 context 目录结构与 harness.yml 的读取在别的调研里。
- 同 Turn 内选中 Skill 读 `skill.path` 时，若包 Skill 停用/切换，已缓存的 catalog 不变，行为未测。
- 被 `disabled` 禁用的高优先级 Skill 仍遮蔽低优先级同名（discovery.ts:35 的顺序），与包覆盖叠加时是否符合预期未确认。
- CLI 是否有测试覆盖 homeDir（现有 test 目录未读）。
