// 首页 V7 候选版本（/preview/home-a|b|c/）共用的文案与截图聚焦区域。
// 三个版本只在一句话定位、叙事顺序和首屏上不同；事实陈述都从这里取，避免各写各的。
// 事实依据是 docs/releases/feature-release-notes.md；术语按 docs/design-docs/多智能体协作/agent-space-概念决策.md
// （不再用 Actor，用 Agent、Agent 名册、协调 Agent、Space）。
import type { FocusPoint } from './home-features';

export const RELEASES_URL = 'https://github.com/WakeUp-Jin/actspace-agent/releases';
export const REPO_URL = 'https://github.com/WakeUp-Jin/actspace-agent';
export const productNote = '产品界面 · 示例数据';

/** 页脚标语：每个候选页的页脚用自己的一句话，方便直接看换了之后的样子。 */
export const taglines = {
  a: '会改进自己的本地 Agent 工作台',
  b: '装在你电脑上的 Agent 工作台，替你干活，也改进自己',
  c: '越用，越是你的 Agent',
} as const;

/** 一句定义：三个版本的首屏都要能在这一句里回答「它是什么」。 */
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
