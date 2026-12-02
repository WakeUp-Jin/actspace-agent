# Q3 引擎应用步骤：系统提示段这一侧（只读调查）

路径前缀省略：`CE` = packages/context/context-engine/src，`PR` = packages/context/prompt/src，`RT` = packages/core/runtime/src，`LOOP` = packages/core/agent-loop/src/loop.ts。

## 1. 引擎的组装流程与插入点

**每个 Step 的调用链（LOOP）**
- `openRequest` 在 LOOP:297 把 `{mode, selectedSkillIds, budgetSummary}` 做成 runtime，LOOP:312 调 `contextInput`。
- `contextInput`（LOOP:357-376）：`resolve` 造出空的 Context（system 为空，conversation 取日志视图，tools 取 `candidate.tools`，`status.plugins["actspace.loop"]` 放 mode 等，LOOP:362-366）。引擎用 `createContextEngine?.(configuration) ?? new ContextEngine(configuration)` 创建（LOOP:372）。有实例就 `reconcile`，没有就 `getContext`（LOOP:375），之后 `toLlmInput`（LOOP:376）。
- 钩子 `agent/request` 换了路由或模型时再调一次 `contextInput`（LOOP:320-323）。每个 Step 结束 `publishContext` 还会 `reconcile` 一次（LOOP:429-431）。所以组装每个 Step 跑 2-3 次，应用步骤必须是 O(段数) 的轻活。

**#assemble（CE/engine.ts:63-77）**
1. `options.resolve(request)` 造空 Context（:64）。
2. 把来源 owner 写进 `status.plugins["actspace.context.owners"]`（:65）。
3. 披露水合 `disclosure.hydrate`（:66）。
4. `sources.apply(base, extensions?.())`（:67）：全部来源，加上按会话登记的扩展来源。
5. 有 session 时处理补充，替换 `content.supplements`、更新 `throughJournalSeq`（:69-75）。
6. `freezeContextView(context)`（:76；CE/context-snapshot.ts:49-60）：每个 section、modelFact 都走 `contextValue`，即 JSON 检查加冻结，键名是密钥的会被拒（request-snapshot.ts:43-55）。

**ContextSourceRegistry.apply（CE/registry.ts:34-83）**
- 来源按 `order` 再按 `id` 排序（:41），逐个执行：写入前检查 `fields` 白名单、冒名（`section.owner !== source.owner` 报错，:53-56）。
- sections 只追加：`[...pending.sections, ...content.sections]`（:60）。
- 有 `cacheKey` 且没变就重放上次的 `values`（:64-66），缓存键是 `[sessionId, logicalAgentScopeId, source.id]`（:46），上限 256（:71）。
- 全部来源之后，没有来源给 tools 就补 `tools: []`（:81）。

**reconcile（engine.ts:48-61）**：先 `#assemble`（:53），再对上一个实例做 `reducers.restore`（:56）并回放事件。生产代码里没有任何地方 `reducers.register`（grep 全包只有定义和测试），`restore` 实际是空操作。

**toLlmInput（engine.ts:121-150）**：`renderSystemPrompt(sortSystemSections(sections).map(s => s.content), modelFacts)`（:122），再转换消息、冻结。它不调来源、不写日志。

**content 是字符串还是对象**
- 类型 `SystemSection.content: RuntimeJsonValue`（CE/types.ts:16）。
- `renderSystemPrompt`（packages/util/shared/src/context-entries.ts:34-38）：字符串 `.trim()`，其他值 `JSON.stringify`，空串过滤掉；有模型事实时在最后追加 `<runtime_facts>\n[JSON]\n</runtime_facts>`（:36）。
- 实际形态：`core/*` 和扩展段是字符串；**规则段是对象 `{title, content}`**（PR/core-contributors.ts:77），所以模型现在看到的是规则的 JSON 串；`core/selected-skills` 是数组 `[{id, source, digest, content}]`（PR/skills/contributor.ts:31-37）。
- 面板和统计靠对象形态识别规则：`ruleFileOf` 要求 `content.content` 是字符串且 `provenance.path` 存在（shared/context-entries.ts:58-62），技能按数组展开（:71-74）。

**应用步骤放哪（结论）**：放在 `#assemble` 末尾，`sources.apply` 与补充处理之后、`freezeContextView` 之前（engine.ts:75 与 :76 之间）。
- 不放来源里：来源的 `cacheKey` 缓存会存下应用前的内容，文本一变就读到旧值（registry.ts:64-69）。
- 不放 `toLlmInput`：请求记录（`requestRecords(converted.context,…)`，LOOP:339；CE/request-snapshot.ts:19）、上下文面板和估算（content-manifest.ts:11）读的是 Context 而不是 LlmInput，放这里它们会保存默认文本，违背 V3-02 §8.2「请求记录里保存最终发出的文本」。
- 放 `#assemble` 末尾，Context 本身就带最终文本，`toLlmInput`、请求记录、面板、统计估算自动一致，也不会被 `restore` 覆盖（目前无 system 的 reducer，但以后加了也安全）。
- 覆盖为空：整段从 `sections` 里删掉。对象形态的规则段即使 `content.content` 为空，仍会被渲染成 JSON，所以必须删掉整个 section，不能只置空串。
- 包自己的段：追加到 sections 末尾，`order` 要大于现有扩展段（session-transcript 4800、side-chat 4900、harness-engineer 4950、english-learning 5000），例如 6000 起。注意 `<runtime_facts>` 仍在 sections 之后（context-entries.ts:36），所以包的段是「所有段的最后」，不是「整个提示词的最后」。

**对每种会话都生效**：所有 Loop 都由 agent-factory 创建，且传了 `createContextEngine: options => engine.create(options)`（RT/harness/agent-factory-plugin.ts:213 子智能体与 fork，:250 主 Agent）。主会话、子智能体、fork、侧边对话、Chat 模式、Harness 工程师会话都是主 Agent 或子 Agent 的 Loop，走同一个 `ContextEngineService.create`（CE/plugin.ts:41）。回退的 `new ContextEngine(configuration)`（LOOP:372）只在测试里用。所以只要把 `texts` 作为 `ContextEngineOptions` 的新可选项，由 `create` 默认填入（和 `disclosure`、`instances`、`reducers` 同一写法，plugin.ts:41），就全覆盖。外部 CLI 子智能体（codex、claude-code）不经过引擎（grep 里 `toLlmInput` 只有 LOOP 用）。

## 2. 引擎怎样 inject 全局服务

- 引擎是会话插件：catalog 里 `loaders: harness`（RT/plugin-catalog.ts:126），manifest `scope: "session"`，`injects: ["session.journal"]`（CE/manifest.ts）。引擎 `apply` 函数（CE/plugin.ts:23）目前不读任何注入服务。
- 现成例子：`context-compaction`。manifest `injects: ["llm.service", "context.engine", "llm.auxiliary-requests"]`（context-compaction/src/manifest.ts），Service 类 `static inject`（context-compaction/src/plugin.ts:19），运行时 `getService(ctx, LLM_AUXILIARY_REQUESTS_SERVICE)`（:36）。`llm.auxiliary-requests` 是全局的：由 host 加载的 `session-runtime` 提供（RT/manifests.ts:20-30，`scope: "global"`，`loaders: host`）。
- Harness 是每个会话单独挂载的隔离树（manifests.ts:33「为每个会话挂载 Harness」），能注入的全局服务必须放进 `DEFAULT_HARNESS_SHARED_SERVICES`（RT/harness/default-harness.ts:38-39）。这个常量同时驱动 `agent-runtime-plugin.ts:32` 的 `inject`、`default-harness.ts:148` 和 :165 的 `sharedServices`。agent-runtime 的 manifest `injects` 是另一份手写清单（manifests.ts:40），要同步加。
- 要让 `context.texts` 被引擎使用，要改的地方：
  1. 新包 `packages/context/context-texts`：manifest `scope: "global"`，`services: ["context.texts"]`，catalog 加一行 `loaders: host`（plugin-catalog.ts，参考 session-runtime 行 :102）。
  2. `DEFAULT_HARNESS_SHARED_SERVICES` 加 `"context.texts"`；manifests.ts:40 的 agent-runtime `injects` 加同名。
  3. context-engine manifest `injects` 加 `"context.texts"`，`create` 里 `getService(ctx, CONTEXT_TEXTS_SERVICE)` 传给 `ContextEngine`。
  4. 若要允许 Host 缺这个服务（例如远程手模式、测试），要走 `OPTIONAL_HOST_SHARED_SERVICES`（default-harness.ts:45）并在 `OPTIONAL_INJECT_FALLBACKS`（default-harness-definition.ts:14-21）写明回退；回退就是「用默认文本」。
- 测试里 `default-harness.test.ts:321` 用 `DEFAULT_HARNESS_SHARED_SERVICES` 造 Host，新增服务会自动带上。

## 3. 系统提示段的全部来源和 id

段的 `order` = 层序 × 1000 + 段内序号，层依次 core/profile/host/agent/plugin（PR/context-source-support.ts:28）。owner 是来源插件 id，不是 `@actspace/core`。

| 段 id（现有） | owner | 形态 | 模板化 | 备注 |
|---|---|---|---|---|
| `core/identity`（order 0） | actspace.context-system | 字符串 | 无变量 | `chat` 时换成 `chatIdentity()`，同 id（core-contributors.ts:42,102,165） |
| `core/safety`（10） | actspace.context-system | 字符串 | 无 | `chat` 时换成 `chatSafety()`，同 id（:43,111,174） |
| `core/output-choice`（20） | actspace.context-system | 字符串 | 无变量，但内嵌常量 `MERMAID_GUIDANCE`（:121-132） | 只有 `!chat && deliverables`，即只在 Agent 模式，Plan 模式没有（:46；context-source-support.ts:23） |
| `core/scripting`（30） | actspace.context-system | 字符串 | 一个布尔 `bundledPython` 决定 `interpreter`（`actspace-python`/`python3`）和第 5 条整句（:138-150） | 只有 `!chat && scripting`（:48）。要拆两个条目，条目 id 取决于 `scripting.python !== undefined`，应用步骤只看到段 id，看不到这个布尔 |
| `host/user-instructions`、`host/shared-user-instructions`（20+i） | actspace.context-rules | **对象** `{title, content}` | 内容是用户文件原文，不是模板 | Chat 也有（只留全局两条，:66）；`provenance.path`、`contentDigest` 在 provenance |
| `host/workspace-instructions`、`host/project-instructions/<相对路径>` | 同上 | 对象 | 项目文件 | V3 不改，见 V3-02 §2.2 |
| `core/selected-skills`（agent 层 0） | actspace.context-skills | **数组**对象 | 每项含 SKILL.md 原文（截到 64KB） | 仅 Agent/Plan 模式 |
| `core/skills-catalog` | actspace.context-skills | **模型事实**，不是段 | `catalog.toPromptCatalog()` 的 JSON | 落进 `<runtime_facts>`；统计在读它（stats-read-model/src/harness-stats-projection.ts:199） |
| `model-prompt` | actspace.context-system | 字符串 | — | `prompt.selectSystem` 有返回值时代替上面四段（context-system/src/source.ts:9-10）；全仓没有任何 Host 设置 `selectSystem`，生产里不触发，V3 可忽略 |
| `session-transcript/v1`（order 4800） | actspace.session-transcript | 字符串 | **有运行时变量 `root`**（转录目录，出现 3 次；session-transcript/src/prompt.ts:5-19），外面包 `<session-history …>` | Chat 模式不写（plugin.ts:181）；按会话 `registerMainSession` |
| `side-chat/v1`（4900） | actspace.side-chat | 字符串 | 无，外包 `<side-chat …>`（prompt.ts:4-12） | 只在 `lineage.origin==="side-chat"` 的会话 |
| `harness-engineer/v1`（4950） | actspace.harness-engineer-prompt | 字符串 | 无（运行相关内容放在第一条任务里，engineer-prompt.ts:3） | 只在带 `harnessEngineer` 标记的会话 |
| `english-learning/v1`（5000） | actspace.english-learning | 字符串 | 无，`readFileSync` 自 `prompts/english-learning.md`（prompt.ts:5） | 只在用户开启后的目标会话 |

- 其他模型事实（不是文本条目）：`core/agent-descriptor`、`host/workspace-facts`、`host/capabilities`、`host/scripting-facts`，由 `context-runtime` 写（context-runtime/src/source.ts:10）。
- 来源与顺序：system 0、runtime 10、rules 20、skills 30（context-*/src/source.ts）。扩展来源 `order: 100`，没有 `cacheKey`，每次都重算（extensions.ts、各 plugin.ts）。
- 外面的 XML 包装（`<side-chat version="1" id="…">` 等）现在是段文本的一部分。条目文本是否含包装是 V3 必须定的事：含，则覆盖者要自己写标签；不含，则应用时再包。
- 「文本里夹运行时数据、要拆模板加变量」的只有两处：`session-transcript/v1`（`{{root}}`）、`core/scripting`（解释器名与第 5 句）。规则和 Skill 是「用户文件内容」，另算（V3-02 §6）。

## 4. Chat 与 Agent 怎么区分，拆 id 的影响面

- 模式 `RuntimeAgentMode = "chat" | "plan" | "agent"`（packages/util/shared/src/runtime-v2/runtime.ts:7），Loop 放进 `status.plugins["actspace.loop"].mode`（LOOP:297,362），来源用 `runtimeInfo(context)` 读（context-source-support.ts:16-19）。
- `contribute()`（:20-32）里 `profile = mode==="chat" ? "chat" : "agent"`，`deliverables = mode==="agent"`（:23）。所以 Plan 模式的身份和安全段与 Agent 相同、没有 output-choice。
- 另外：`resolveForTurn(..., chat)` 在 Chat 下只读全局规则源（prompt/src/plugin.ts:47-52）；Chat 请求 `cacheRetention: "long"`（LOOP:312）。
- 拆 id 的两种做法：
  - **A 改来源 id**：`core-contributors.ts:42-43` 在 chat 下用 `chat/identity`、`chat/safety`。受影响只有：该文件、`prompt/src/test/output-choice.test.ts:22`、`scripting.test.ts`、`agent-factory-plugin.test.ts:17-40`（用 `core/identity` 只是占位）。
  - **B 只在应用步骤映射**：Context 里的 id 不动，应用步骤用 `runtimeInfo(context).mode` 算 `system/chat/identity`。scripting 的两个条目做不到（看不到 `python` 布尔），要给 `SystemSection` 加一个可选字段（例如 `entry: {id, vars}`）由来源填。
- 按 section id 字符串使用的代码（grep 结果，生产代码）：
  - `apps/desktop/src/renderer/trajectory/context-sections.ts:19,27`：`core/skills-catalog`、`core/selected-skills`、`host/user-instructions`、`host/shared-user-instructions`、`host/workspace-instructions` 的中文标题映射，找不到就退回显示 id；`fixed()` 按 owner（`actspace.context-system`）判定系统段（:12）。
  - `shared/context-entries.ts:20-21`：`core/skills-catalog`、规则 owner 集合；分桶（rules/skills/systemPrompt）按 **owner**，不是 id（:70）。
  - `stats-read-model/src/harness-stats-projection.ts:199`：`core/skills-catalog`（模型事实）。
  - 面板条目 key 是 `["section", owner, id]`（context-entries.ts:78），id 变了 key 变，只影响同一会话里「前后对比」一次。
  - 面板和统计不按 `core/identity` 等 id 分桶，**分桶看 owner**。结论：保持 Context 里的 owner 不变，轨迹视图的系统行和统计分桶不受影响。包的新段若用别的 owner，会在轨迹里被当成「动态补充」行（context-sections.ts:17-25），需要显式处理或沿用 `actspace.context-system`。
  - 旧会话的 `request/system-prompt` 记录里存着旧 id，轨迹对比相邻记录用 `[owner,id]`（context-sections.ts:43），改 id 后升级时会出现一次「删除+新增」，无害。

## 5. 何时重算：context.texts 在空闲时变了，下一轮会不会用上

- **会自动用上，不需要显式失效**，前提是应用步骤放在 `#assemble` 末尾（上面 §1）。理由：
  - 组装每个 Step 都重新跑（LOOP:375、:429），不是只在 Turn 开头；`ContextInstanceRegistry.commit` 总是整份替换，摘要变了 `contextRevision` 加一（instances.ts:69-70）。
  - 来源缓存只缓存来源自己的贡献（registry.ts:21,64-69），应用步骤在缓存之外。
  - `cacheKey` = `promptSourceKey` = `[turnId, routeId, model, runtimeInfo]`（context-source-support.ts:35-37），system/runtime/rules/skills 四个来源都用它（context-system 另加 `selectSystem`，source.ts:7）。Turn、路由、模型、模式、选中 Skill、Host 事实变了才重算；这和 `context.texts` 无关。
  - 提示词、工具记录按 digest 去重写日志（LOOP:391-394），文本变了 digest 变，自动写新的 `request/system-prompt`。
- 需要注意的缓存或陈旧点：
  1. `SystemPromptService.resolveForTurn` 按 `工作区\0turnId\0chat` 缓存规则和 Skill 源（prompt/src/plugin.ts:44-58，上限 256）。这只缓存磁盘上的默认内容，每个 Turn 重新读；应用步骤作用在它的输出上，不受影响。
  2. 面板的 `getProjection` 读的是上一次提交的实例（plugin.ts:31-34；projection.ts 按 Context 对象做 WeakMap 缓存，:7）。空闲时文本变了，面板在下一个请求之前仍显示旧文本，没有失效钩子；要即时刷新需另加。
  3. 同一 Turn 里文本变了，下一个 Step 就会换。V3 的「空闲后生效」靠 context-files 插件在空闲时才重载来保证，引擎侧没有额外保护。若要「Turn 内不变」，应用步骤要按 `turnId` 缓存一份文本快照。
  4. provider 的提示词缓存：系统段变了第一次请求会未命中，属预期。fork 与父会话共用同一份文本，只要两者请求时文本没变，系统提示词保持一致（agent-factory-plugin.ts:123-127、:302）。

## 建议的插入点

1. `ContextEngineOptions` 加可选 `texts`（CE/engine.ts:18-30），`ContextEngineService.create` 默认填入（CE/plugin.ts:41）。
2. 新增 `CE/apply-texts.ts` 一个纯函数 `applyTexts(context, texts, mode)`；在 `#assemble` 的 `return freezeContextView(context)`（engine.ts:76）之前调用。没有 `texts`（测试、缺服务）时原样返回。
3. 函数做三件事：逐段算条目 id（`system/` + 段 id，Chat 与 scripting 的变体见 §4），向 `texts` 取最终文本，规则段保留 `{title, content}` 对象形态只换 `content`；覆盖为空则删段；追加各包的 `system/bundle/<包名>` 段（order 6000+，owner 沿用 `actspace.context-system` 以免轨迹错分类）。
4. `SystemSection` 加可选字段给来源带变量，例如 `entry?: { id: string; vars?: Record<string,string> }`，供 `session-transcript`（`root`）和 `core/scripting`（是否自带 Python）使用；`core-contributors.ts`、session-transcript 的来源填它。
5. 默认文本的登记（V3-02 §8.1）由 `prompt` 包做，登记时给出 `{{变量}}` 模板；应用时用来源送来的当前文本作为默认，`texts` 负责叠加覆盖和追加（若覆盖文本里含变量，再用 `vars` 渲染）。
6. 要改的相邻处：`DEFAULT_HARNESS_SHARED_SERVICES`、manifests.ts:40、`plugin-catalog.ts` 新一行、context-engine manifest 的 `injects`（§2）；文档 `agent-context-engine.md` 的「来源」「每个 Step」「从 Context 到 LlmInput」三节要加应用步骤（V3-02 §9 已列）。

## 没查清的

- 缺 `context.texts` 时的行为：是 Harness 挂载失败，还是回退默认文本？这取决于是否放进 `OPTIONAL_HOST_SHARED_SERVICES`，要和 Host 组合（远程手模式 `hand`）一起定；没有查到哪些 Host 组合不加载 session-runtime 这一类服务。
- host 加载的 `context-texts` 在 context-files 插件重载时，会不会让依赖它的每个会话 Harness 重挂载（Cordis 的 inject 重载语义，每会话 Harness 是单独的树）。没读 Cordis 适配层和 `HarnessControl`，没确认。
- fork 的模式：fork 继承父的主 Agent 描述和扩展（agent-factory-plugin.ts:123-127），但没确认 fork 的 `runtime.mode` 是否总等于父会话当时的模式（影响应用步骤选 Chat 还是 Agent 的条目）。
- `PromptExtensionRegistry.list` 对子智能体只返回 scope 为自己的来源（extensions.ts:16-18）：子智能体拿不到 session-transcript 等主会话扩展段，这是现状；应用步骤不改变这一点，是否要让「包自己的段」对子智能体也生效，V3-02 §4 写的是「全局生效」，要确认意图。
- 补充里的固定措辞（运行状态 supplement，context-runtime/src/source.ts:12；后台任务、导航）不是系统段，不在这个应用步骤里，属于 `message/supplement/…` 条目，由各来源自己取 `texts`，这里没展开。
- `ContextSource.get` 里是否有别的插件（自写插件）会往 `system.sections` 写自己的段：registry 允许任何来源写，所以条目登记表里不会有它们的默认文本，应用步骤对「没登记的段」要原样放过（需要在设计里写明）。
