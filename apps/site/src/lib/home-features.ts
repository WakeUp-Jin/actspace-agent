// 首页的文案和示例数据。组件在 components/home/，截图在各组件里按 id 对上。
// 事实依据是 docs/releases/feature-release-notes.md；术语按 docs/design-docs/多智能体协作/agent-space-概念决策.md
// （不用 Actor，用 Agent、Agent 名册、协调 Agent、Space）。
export interface Direction { id: string; status: 'live' | 'wip'; name: string; summary: string; done: string; next?: string; icon: string; }

export const statusLabel = { live: '已上线', wip: '进行中' } as const;

/** 页面描述（搜索结果和分享卡片里的那段话）。 */
export const definition =
  'ActSpace 是一个开源的桌面 Agent 应用。Agent 在你的电脑上读代码、跑命令、改文件，交付可以审阅的结果；用久了，它会按你的项目改进自己的工具和提示词，改之前先评估，由你批准。';

/** 在哪用。icon 是 24 viewBox 的线性图标 path。 */
export const platforms = [
  { name: 'macOS', icon: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM2 20h20M9 17v3M15 17v3' },
  { name: 'Windows', icon: 'M3 5.5 11 4v7.5H3zM13 3.7 21 2.5v9H13zM3 13h8v7.5L3 19zM13 13h8v8.5l-8-1.2z' },
  { name: 'Linux 服务器', icon: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01' },
  { name: '手机网页', icon: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2' },
] as const;

// 「Harness 自进化的流程」：一夜的时间线，跟着同一条示例修改（bash 输出太长）从凌晨走到早上你批准。
// 示例修改、评估题目和桌面端的示例数据一致：apps/desktop/src/renderer/mock/harness-evolution-fixture.ts。
// 产品里的 Harness 没有版本号，只有「当前版本」和「上一个批准过的版本」，画面里不要编号。

/** 时间线跟着走的那条修改。plugin 是它变成插件以后的名字，和首屏舞台结尾那个虚线插件是同一个。 */
export const evolveExample = {
  title: 'bash 输出太长时，只留开头和结尾',
  why: 'bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。',
  kind: '工具插件',
  change: '替换内置插件 core.shell',
  plugin: '精简 bash 输出',
} as const;

/** 「发现」：Harness 工程师这次运行找到的问题。第一条就是 evolveExample。 */
export const evolveFindings = [
  { why: evolveExample.why, fix: evolveExample.title, kind: evolveExample.kind, follow: true },
  { why: '近 7 天，整文件读取超过 2000 行的有 38 次，其中 21 次随后触发了压缩。', fix: '读大文件时先用 offset / limit 分段读', kind: '上下文', follow: false },
  { why: '近 7 天有 14 次在会话里手算日期差，算错了 3 次。', fix: '新写 date_diff 工具，并给它补一句使用说明', kind: '工具插件、上下文', follow: false },
  { why: '系统提示里关于会话记录的一句，模型从来用不上，每个请求白占 103 字符。', fix: '精简系统提示里的身份说明', kind: '上下文', follow: false },
] as const;

/** 「修改」：这条修改的 diff。lines 每行是 [符号, 内容]。 */
export const evolveDiffs: { path: string; add: number; del: number; hunk: string; lines: [string, string][] }[] = [
  { path: 'bundles/quiet-bash/plugins/shell/output.ts', add: 3, del: 1, hunk: '@@ -22,6 +22,10 @@', lines: [
    ['-', '  return out;'],
    ['+', '  const lines = out.split("\\n");'],
    ['+', '  if (lines.length <= 200) return out;'],
    ['+', '  return [...lines.slice(0, 50), `… 省略 ${lines.length - 100} 行 …`, ...lines.slice(-50)].join("\\n");'],
  ] },
  { path: 'harness.yml', add: 1, del: 0, hunk: '@@ -14,6 +14,7 @@', lines: [[' ', '  - notes'], ['+', '  - quiet-bash']] },
];
export const evolveShipping = ['开分支', '提交', '运行检查', '申请上线'] as const;

/** 「评估」：评估用的题。每道题做 EVAL_RUNS 次，后两个数字是改前、改后做对的次数。 */
export const EVAL_RUNS = 2;
export const evolveEvalTasks: [name: string, before: number, after: number][] = [
  ['fix-git', 2, 2], ['regex-log', 1, 2], ['sqlite-with-gcov', 0, 1], ['configure-git-webserver', 2, 2], ['nginx-request-logging', 2, 2],
  ['openssl-selfsigned-cert', 2, 2], ['password-recovery', 0, 0], ['chess-best-move', 1, 1], ['polyglot-c-py', 0, 0], ['build-linux-kernel-qemu', 2, 2],
];

/** 「开始运行」：它读的近 7 天会话。bash 是 bash 输出占上下文的百分比，compacted 是有没有因为工具输出太长被迫压缩。 */
export const evolveSessions: { name: string; bash: number; compacted: boolean }[] = [
  { name: '修复登录回调', bash: 58, compacted: true },
  { name: '把登录页的表单校验补完', bash: 22, compacted: false },
  { name: '升级构建脚本', bash: 47, compacted: true },
  { name: '整理 API 类型', bash: 12, compacted: false },
  { name: '排查偶发的测试超时', bash: 52, compacted: true },
  { name: '会话列表改游标分页', bash: 31, compacted: false },
  { name: '迁移到新的日志库', bash: 44, compacted: true },
];

/** 时间线。前五条是夜里 Harness 工程师自己做的，最后一条是早上你打开应用；每条对应右边一张画面（按 id 对上）。 */
export const evolveNight = [
  { id: 'start', time: '03:00', title: 'Harness 工程师开始运行', body: '读近 7 天的会话' },
  { id: 'find', time: '03:06', title: '发现', body: `找到 ${evolveFindings.length} 处反复出问题的地方` },
  { id: 'edit', time: '03:18', title: '修改', body: '各开一个分支改插件，改完跑检查' },
  { id: 'eval', time: '03:40', title: '评估', body: '改前改后做同一组题' },
  { id: 'submit', time: '04:52', title: '申请上线', body: '检查都过了，等你批准' },
  { id: 'open', time: '09:12', title: '你打开 ActSpace', body: `${evolveFindings.length} 条修改等你批准` },
] as const;

export const evolveFacts = [
  { title: '可修改范围', body: '工具、提示词、规则和 Skill。每个 Agent 各改各的。' },
  { title: '触发方式', body: 'Harness 工程师每天 03:00 运行。你也可以在会话里直接说。' },
  { title: '失败回滚', body: '加载失败自动回到上一个版本。批准后 5 秒内可以撤销。' },
  { title: '派生新 Agent', body: '可以「批准并起名」，变成名册里一个新的 Agent。' },
] as const;

/** 「ActSpace 有何不同」：左边是多数 Agent 产品的常见做法，右边是 ActSpace。一格一句话。 */
export const differences = [
  { topic: '工具和提示词', common: '厂商定好，所有人同一套', ours: '全是插件，Agent 按你的项目改' },
  { topic: '同样的错犯第二次', common: '你换个说法再试', ours: '它每天复盘，提出修改等你批' },
  { topic: '攒下来的经验', common: '散在聊天记录里', ours: '归到有名字的 Agent，留在名册里' },
  { topic: '事情变大', common: '一个会话里临时开子智能体', ours: '几个 Agent 进同一个 Space，有人协调' },
  { topic: '过程', common: '只看得到回复和工具调用', ours: '还看得到上下文，整段可以回放' },
  { topic: '模型和数据', common: '绑定一家模型、一个账号', ours: '模型自己接，数据在本机，代码开源' },
] as const;

/** 大图页签：一张大图配一句话。id 对应组件里的截图（components/home/Team.astro、Features.astro）。
    size 是窗口在底板里的宽度，tint 是底板颜色；phoneAlt 有值时，底板右边再叠一张手机截图。 */
export interface FeatureView { id: string; tab: string; title: string; body: string; href: string; link: string; size?: 'narrow' | 'mid'; tint: 'sage' | 'lilac' | 'peach'; alt: string; phoneAlt?: string; }

/** 「用 Space 协调多个 Agent」的五个页签。 */
export const teamViews: FeatureView[] = [
  { id: 'roster', tab: 'Agent 名册', title: '按角色配置专属 Agent', body: '每个 Agent 有自己的模型和配置。本机的 Claude Code、Codex 也在里面。', href: '/docs/agent-roster/', link: '了解 Agent 名册', tint: 'peach', alt: 'Agent 名册界面（示例数据）：我的 Agent、Claude Code、Codex，以及前端、测试、后端等 Agent' },
  { id: 'space', tab: 'Space', title: '任务拆解与派发', body: '你给出目标，协调 Agent 拆任务、派给成员、跟到完成。', href: '/docs/space/', link: '了解 Space', tint: 'lilac', alt: 'Space 界面（示例数据）：协调 Agent 把页面拆分、补测试、接口分给三个成员' },
  { id: 'board', tab: '看板', title: '实时任务看板', body: '协调 Agent 派活时自动记一条。卡住的、做完的都在上面。', href: '/docs/space/#右栏的面板', link: '了解 Space 的面板', tint: 'sage', alt: 'Space 的看板（示例数据）：五项任务各有负责的成员和状态，其中一件卡住，下面是成员发的通知' },
  { id: 'inbound', tab: '外部消息', title: '外部消息接入', body: '飞书、GitHub、邮件、定时和 Webhook 来的事件，变成发给协调 Agent 的消息，不用你转述。', href: '/docs/space/#订阅与渠道', link: '了解订阅与渠道', tint: 'peach', alt: '协调 Agent 的对话（示例数据）：飞书、GitHub、邮件和 Webhook 来的消息排在时间线里，其中两条已经回复' },
  { id: 'servers', tab: '服务器', title: '在服务器上持续运行', body: '离开电脑后，在手机上查看进展、处理审批。', href: '/docs/servers-and-hands/', link: '了解服务器上的 Agent', tint: 'lilac', alt: '设置里的 Agent 服务器（示例数据）：一台只借工具的手，两台服务器上的 Agent', phoneAlt: '手机网页端：服务器「开发机 devbox」上的会话列表，底部弹出一条等你审批的命令，可以拒绝或允许一次' },
];

/** 「每一步都可观测」的八个页签。 */
export const featureViews: FeatureView[] = [
  { id: 'context', tab: '上下文', title: '上下文构成', body: '系统提示词、工具、规则、Skills 和会话，各占多少一眼看清。', href: '/docs/context/', link: '了解上下文管理', size: 'narrow', tint: 'sage', alt: '上下文面板（示例数据）：当前约 72.2K / 200K tokens，按类别拆分的明细和上下文事件' },
  { id: 'trajectory', tab: '执行轨迹', title: '执行轨迹回放', body: '读了什么、跑了什么、哪里失败，按时间排好。', href: '/docs/agent-turn/#记录与观察', link: '了解一次 Agent 执行', tint: 'lilac', alt: '执行轨迹界面（示例数据）：按轮次排开的时间线，下面逐行列出用户、助手和工具调用' },
  { id: 'compaction', tab: '压缩', title: '上下文自动压缩', body: '上下文快满时，较早的历史压成分节的摘要；原始记录保留。', href: '/docs/context/#何时压缩', link: '了解压缩', tint: 'peach', alt: '对话里正在压缩上下文（示例数据，开了精灵模式）：一个小精灵把较早的消息一块块推成一条，旁边写着「正在压缩上下文」' },
  { id: 'subagents', tab: '子 Agent', title: '用子 Agent 分担检索', body: '独立的检索分出去做，主会话保留全貌。', href: '/docs/subagents/', link: '了解子 Agent', tint: 'sage', alt: '子 Agent：左边是主会话，右边列出运行中和已结束的子 Agent' },
  { id: 'background', tab: '后台任务', title: '长命令放到后台运行', body: '测试、开发服务器在后台跑，结束后自动通知 Agent，输出随时能看。', href: '/docs/bash/#长任务在后台运行', link: '了解后台任务', tint: 'lilac', alt: '后台任务（示例数据）：对话里是「运行全量测试」完成的通知，右栏是这条任务的命令、运行时长和输出' },
  { id: 'selftool', tab: '加工具', title: '让 Agent 新增工具', body: '在会话里提出需求，Agent 写成插件；你批准后当轮可用。', href: '/docs/harness-tools/', link: '了解让 Agent 新增工具', tint: 'peach', alt: '会话里的一张修改插件卡片（示例数据）：Agent 新写了 date_diff 工具，列出 5 个文件的改动，等你拒绝或批准' },
  { id: 'stats', tab: 'Harness 统计', title: 'Harness 运行统计', body: '每次请求的固定开销、白占上下文的工具、失败率，都有数字。', href: '/docs/harness-evolution/', link: '了解 Harness 自进化', tint: 'sage', alt: 'Harness 统计页（示例数据）：三条值得关注，五张指标卡，下面按工具列出占用和使用次数' },
  { id: 'usage', tab: '用量', title: '用量与费用统计', body: '请求、Token、缓存和费用，按时间统计。', href: '/docs/usage/', link: '了解用量统计', tint: 'lilac', alt: '使用统计：请求数、Token、费用和缓存命中率，下面是请求日志' },
];

/** 没有配图的基础功能只列名字：[名字, 文档 slug]。 */
export const moreBasics: [name: string, slug: string][] = [
  ['审批', 'tools-and-approvals'], ['读写文件', 'files-and-search'], ['Bash', 'bash'], ['Review', 'review'], ['Skills', 'skills'], ['模型', 'model-selection'],
  ['Browser Use', 'browser'], ['联网搜索', 'web-tools'], ['工作区与 Worktree', 'workspaces'], ['会话与分支', 'sessions'], ['文件预览', 'file-preview'], ['命令行', 'cli'],
];

// 「方向」：开发计划页顶部的三张方向卡，状态以用户确认为准。id 是首页上对应区块的锚点；
// done / next 须与 docs/roadmap.md 的条目对得上，next 没有对应的未完成条目时不写。
export const directions: Direction[] = [
  { id: 'features', status: 'live', name: '上下文管理引擎', summary: '长任务压缩与可检查的上下文。', done: '插件化上下文、结构化压缩、渐进披露与上下文面板', next: 'Agent 记忆模块', icon: 'M12 3 3 8l9 5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5' },
  { id: 'harness', status: 'live', name: 'Harness 自进化', summary: '工具、上下文与行为都是插件，Agent 按你的项目改进它们。', done: 'V1–V4：会话里新增或修改工具；Harness 自己发现问题、提出修改，评估后由你批准', next: 'Agent 评估模块', icon: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 12a6 6 0 0 1-6 6H9M18 3v.5' },
  { id: 'team', status: 'live', name: 'Agent 与 Space', summary: '各有专长的 Agent，在 Space 里一起解决一件事。', done: '多 Agent 协作运行时：名册、协调 Agent、消息与共享看板；Claude Code、Codex 和服务器上的 Agent 都能当成员', next: 'Agent 记忆模块', icon: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 11a3 3 0 1 0 0-6M21 20a6 6 0 0 0-5-5.9' },
];
