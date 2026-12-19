// 首页文案数据与截图聚焦区域。首屏插件与任务演示在 components/home/Hero.astro 里，这里只放可复用的列表。
// 事实依据是 docs/releases/feature-release-notes.md；术语按 docs/design-docs/多智能体协作/agent-space-概念决策.md
// （不用 Actor，用 Agent、Agent 名册、协调 Agent、Space）。
// icon 是 24 viewBox 的线性图标 path，首页基础功能卡片用。
export interface Capability { title: string; description: string; slug: string; icon: string; }
export interface Direction { id: string; status: 'live' | 'wip'; name: string; summary: string; done: string; next?: string; icon: string; }

export const statusLabel = { live: '已上线', wip: '进行中' } as const;

// 「现状」：今天就能用的 Coding Agent 能力，每项链到对应文档。
export const todayCapabilities: Capability[] = [
  { title: '读取与检索', description: '按需读取文件、搜索代码，先弄清项目再动手。', slug: 'files-and-search', icon: 'M14 3v5h5M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 13h6M9 17h6' },
  { title: '编辑与 Review', description: '改动直接写进文件，逐个检查差异再决定保留。', slug: 'review', icon: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' },
  { title: 'Bash', description: '让 Agent 在当前项目里运行命令、构建与测试，输出回到对话。', slug: 'bash', icon: 'M4 17l6-5-6-5M12 19h8' },
  { title: '审批策略', description: '决定哪些操作直接执行，哪些先问你。', slug: 'tools-and-approvals', icon: 'M12 3l8 3v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6zM9 12l2 2 4-4' },
  { title: 'Skills', description: '把常用的工作方法装进 Skill，带进下一项任务。', slug: 'skills', icon: 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM5 18l.7 1.8L7.5 20.5l-1.8.7L5 23l-.7-1.8-1.8-.7 1.8-.7z' },
  { title: '子 Agent', description: '把独立的检索拆给子 Agent，主会话保留全貌。', slug: 'subagents', icon: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9' },
  { title: '模型与推理', description: '连接自己的服务商，按任务选模型与思考强度。', slug: 'model-selection', icon: 'M12 2a4 4 0 0 1 4 4v1a4 4 0 0 1 3 7 4 4 0 0 1-3 7h-8a4 4 0 0 1-3-7 4 4 0 0 1 3-7V6a4 4 0 0 1 4-4zM9 12h6M12 9v6' },
  { title: 'Browser Use', description: '需要浏览器的任务，打开网页、点击与截图。', slug: 'browser', icon: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20' },
];

// 「方向」：开发计划页顶部的三张方向卡，状态以用户确认为准。id 是首页上对应区块的锚点；
// done / next 须与 docs/roadmap.md 的条目对得上，next 没有对应的未完成条目时不写。
export const directions: Direction[] = [
  { id: 'context', status: 'live', name: '上下文管理引擎', summary: '长任务压缩与可检查的上下文。', done: '插件化上下文、结构化压缩、渐进披露与上下文面板', next: 'Agent 记忆模块', icon: 'M12 3 3 8l9 5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5' },
  { id: 'harness', status: 'live', name: 'Harness 自进化', summary: '工具、上下文与行为都是插件，Agent 按你的项目改进它们。', done: 'V1–V4：会话里新增或修改工具；Harness 自己发现问题、提出修改，评估后由你批准', next: 'Agent 评估模块', icon: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 12a6 6 0 0 1-6 6H9M18 3v.5' },
  { id: 'space', status: 'live', name: 'Agent 与 Space', summary: '各有专长的 Agent，在 Space 里一起解决一件事。', done: '多 Agent 协作运行时：名册、协调 Agent、消息与共享看板；Claude Code、Codex 和服务器上的 Agent 都能当成员', next: 'Agent 记忆模块', icon: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 11a3 3 0 1 0 0-6M21 20a6 6 0 0 0-5-5.9' },
];

// 真实界面功能块（components/home/FeatureShot.astro）：左边说明，右边截图。
// 每个要点对应截图里的一块区域，rect 是相对整张图的 [左, 上, 宽, 高]（0–1）。
export interface FocusPoint { title: string; detail: string; rect: [number, number, number, number]; }

export const trajectoryPoints: FocusPoint[] = [
  { title: '时间线', detail: '输入、模型、工具按轮次排开，慢在哪一步一眼看出。', rect: [0, 0.05, 0.55, 0.115] },
  { title: '调用与结果', detail: '参数和返回并排列出，不用逐个展开。', rect: [0, 0.2, 0.72, 0.4] },
  { title: '失败与停止', detail: '报错、重试、停止和压缩，都按发生顺序记着。', rect: [0, 0.595, 0.62, 0.36] },
];

export const approvalPoints: FocusPoint[] = [
  { title: '确认后才执行', detail: '命令原样列出，标明在沙盒还是真实环境里跑。', rect: [0.05, 0.255, 0.89, 0.26] },
  { title: '按命令放行', detail: '同类命令可在本会话放行，换个会话重新问。', rect: [0.645, 0.425, 0.29, 0.08] },
  { title: '权限模式', detail: '「替我审批」让模型先把关，「完全权限」不再逐条确认，硬性安全检查照旧生效。', rect: [0.125, 0.655, 0.185, 0.245] },
];

export const contextPoints: FocusPoint[] = [
  { title: '每次请求带了什么', detail: '按系统提示词、工具、规则、Skills 和会话拆开。', rect: [0.02, 0.325, 0.96, 0.27] },
  { title: '结构化压缩', detail: '快到上限时，旧历史收成摘要，目标和没做完的事都留下。', rect: [0.02, 0.6, 0.96, 0.165] },
  { title: '渐进披露', detail: 'Skill、规则和文件用到时才放进来。', rect: [0.02, 0.77, 0.96, 0.19] },
];

export const RELEASES_URL = 'https://github.com/WakeUp-Jin/actspace-agent/releases';
export const REPO_URL = 'https://github.com/WakeUp-Jin/actspace-agent';
export const productNote = '产品界面 · 示例数据';

/** 一句定义，回答「ActSpace 是什么」。首页的页面描述用它。 */
export const definition =
  'ActSpace 是一个开源的桌面 Agent 应用。Agent 在你的电脑上读代码、跑命令、改文件，交付可以审阅的结果；用久了，它会按你的项目改进自己的工具和提示词，改之前先评估，由你批准。';

/** 三句话说清：是什么、做什么、不同在哪。 */
export const essentials = [
  { label: '它是什么', title: '装在你电脑上的 Agent 工作台', body: '开源，macOS、Windows、Linux 都能用。模型自己接，会话和设置留在本机的 ~/.actspace/。' },
  { label: '它做什么', title: '把一件事从头做到能交付', body: '读项目、改文件、跑命令和测试，最后列出改了什么、生成了什么。会改变环境的操作先问你。' },
  { label: '不同在哪', title: '它会改进自己，而且改给你看', body: '工具、提示词和上下文规则都是插件。Agent 可以改它们，先对比改前改后的表现，你批准了才生效。' },
] as const;

/** 「和现在的 Agent 有什么不同」：左边是多数 Agent 产品的常见做法，右边是 ActSpace。 */
export const differences = [
  { topic: '工具和提示词', common: '厂商定好，所有人用同一套，跟着版本更新。', ours: '全部是插件。Agent 可以新增、修改、替换，按你的项目调整。' },
  { topic: '同样的错犯第二次', common: '你换个说法再试，或者自己写一条规则。', ours: 'Harness 工程师每天读历史会话和指标，提出修改，先评估再交给你。' },
  { topic: '攒下来的经验', common: '散在聊天记录和规则文件里。', ours: '归到一个有名字的 Agent，留在名册里，下次直接找它。' },
  { topic: '事情变大', common: '在一个会话里临时开几个子智能体。', ours: '几个 Agent 进同一个 Space，协调 Agent 拆任务、派活、盯到做完。' },
  { topic: '过程', common: '看得到回复和工具调用。', ours: '另外看得到每次请求带了哪些上下文、各占多少，整段执行可以回放。' },
  { topic: '模型和数据', common: '多数绑定一家模型和一个账号。', ours: '模型自己接，数据在本机，代码开源（Apache-2.0）。' },
] as const;

/** 自进化的四步。 */
export const evolveSteps = [
  { title: '发现', body: 'Harness 工程师默认每天 03:00 读历史会话和 Harness 指标，找反复出问题的地方。你也可以在会话里直接让 Agent 改。' },
  { title: '修改', body: 'Agent 在插件仓库里开分支、写代码或改文本、跑检查，再申请上线。' },
  { title: '评估', body: '现在的版本和改后的版本做同一组题。变差的退回去重改，不会来烦你。' },
  { title: '你决定', body: '原因、依据、评估和 diff 摆在一页里。批准才合进主线；加载失败自动回到上一个版本。' },
] as const;

/** 想法：官网文字要表达的立场。每条一句主张、一句展开。 */
export const beliefs = [
  { claim: '没有一个 Agent 能解决所有问题', body: '一套工具、一段提示词、一种压缩方式，都是对「问题长什么样」的假设。假设对上了就好用，对不上就别扭。' },
  { claim: '应该是 Agent 适应你的项目', body: '多数产品给所有人同一个 Agent，由你去适应它。我们反过来：模型之外的每一部分都可以换。' },
  { claim: '会改自己，不等于放任自己', body: '每一次修改都有原因、有对比、有 diff，要你点头，也随时退得回去。' },
  { claim: '经验要留得下来', body: '一个 Agent 在你的项目里学到的东西，不该随会话结束而消失。它应该有名字，下次还能找到。' },
  { claim: '看不见的东西没法信任', body: '模型这次看到了什么、做了哪几步、哪一步问过你，都应该查得到。' },
] as const;

export const evolutionDetailPoints: FocusPoint[] = [
  { title: '为什么改', detail: '原因和依据来自真实会话：哪类输出占了多少上下文、哪几次因此出问题。', rect: [0.064, 0.236, 0.873, 0.281] },
  { title: '改了有没有用', detail: '同一组题，现在的版本和改后的版本各做一遍，结果并排。', rect: [0.064, 0.504, 0.873, 0.242] },
  { title: '改了什么', detail: '替换了哪个插件、什么时候生效、每个文件的 diff。', rect: [0.064, 0.734, 0.873, 0.24] },
  { title: '你来决定', detail: '批准后合进主线，5 秒内可撤销；拒绝时写的理由会留档。', rect: [0.809, 0.025, 0.132, 0.068] },
];

export const rosterPoints: FocusPoint[] = [
  { title: '我的 Agent', detail: '以前攒下的自进化成果都在它身上，想用就在它下面开会话。', rect: [0.052, 0.123, 0.298, 0.218] },
  { title: 'Claude Code 和 Codex', detail: '本机装了的外部引擎也进名册，可以单独聊，也可以拉进 Space。', rect: [0.351, 0.123, 0.583, 0.218] },
  { title: '各有专长', detail: '每个 Agent 有自己的名字、模型和配置，自进化只改它自己。', rect: [0.052, 0.345, 0.896, 0.424] },
  { title: '服务器上的 Agent', detail: '连上的 Linux 服务器也在这里：配了模型是 Agent，没配是只借工具的「手」。', rect: [0.052, 0.772, 0.896, 0.21] },
];

export const spaceTeamPoints: FocusPoint[] = [
  { title: '协调 Agent 派活', detail: '你说要什么，它看名册分给合适的 Agent，缺人就新建一个。', rect: [0.022, 0.092, 0.642, 0.256] },
  { title: '成员各干各的', detail: '谁在工作、谁出错了、谁等你批准，右栏按状态分好。', rect: [0.701, 0.071, 0.294, 0.691] },
  { title: '要你点头的事', detail: '写文件、加订阅都先停下来问你，集中在输入框上方。', rect: [0.022, 0.471, 0.642, 0.328] },
  { title: '做得好的留下', detail: '临时建的 Agent 做完一件事，你可以把它留进名册。', rect: [0.022, 0.805, 0.642, 0.111] },
];

/** 在哪用。 */
export const platforms = [
  { name: 'macOS', detail: 'Apple 芯片与 Intel，DMG 安装。', icon: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM2 20h20M9 17v3M15 17v3' },
  { name: 'Windows', detail: 'x64 便携版，解压即用，命令走 PowerShell。', icon: 'M3 5.5 11 4v7.5H3zM13 3.7 21 2.5v9H13zM3 13h8v7.5L3 19zM13 13h8v8.5l-8-1.2z' },
  { name: 'Linux 服务器', detail: '装成系统服务常驻，当 Agent，或者只当「手」。', icon: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01' },
  { name: '手机网页', detail: '粘贴连接码配对，在手机上看会话、批审批。', icon: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2' },
] as const;

/** 事情怎么进来：Space 订阅与渠道。 */
export const channels = ['飞书', 'GitHub PR', '邮件', '定时', 'Webhook'] as const;
