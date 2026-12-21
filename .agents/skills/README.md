# 仓库里装的 skill

这里的 skill 用 `npx skills` 管理，来源和版本记在仓库根的 `skills-lock.json`。更新用 `npx skills update <名字>`，新增用 `npx skills add <owner/repo> --skill <名字> -a cursor`，不要手改目录里的文件。

| skill | 来源 | 什么时候用 |
|---|---|---|
| `frontend-design` | anthropics/skills | 定页面的视觉方向：避开「米白底 + 衬线大标题」「等大圆角卡片」这类默认长相。 |
| `impeccable` | pbakaus/impeccable | 评审、打磨或重做一个已有页面；自带检查程序 `scripts/impeccable detect`。 |
| `humanizer-zh` | op7418/Humanizer-zh | 改中文文案时查 AI 腔：强凑三段、「不是 X 而是 Y」、空话、套话收尾。 |
| `web-design-guidelines` | vercel-labs/agent-skills | 合并前按 Vercel 的界面规则查可访问性和交互细节。 |
| `emil-design-eng`、`animate`、`review-animations`、`find-animation-opportunities`、`animation-performance` | emilkowalski/skills | 做或审动效时用；不做动效不用读。 |
| `ui-ux-pro-max` | nextlevelbuilder/ui-ux-pro-max-skill | 查配色、字体搭配、图表类型的资料库。 |
| `llm-agent-dev` | WakeUp-Jin/agent-harness-dev | 写 Agent 后端。 |

## 用 impeccable 时的约定

- 第一次运行，它会从 GitHub Releases 下载检查程序到用户目录（按 `scripts/engine-checksums.txt` 校验），不写进仓库。
- 运行时带上 `DO_NOT_TRACK=1 IMPECCABLE_NO_UPDATE_CHECK=1`，关掉匿名统计和更新检查。
- 不装它的编辑钩子（`impeccable hooks on`）：钩子在模型审批之外运行。它因此会提示「hook-not-installed」，不用处理。
- 它的评审流程默认开两个子智能体；这个仓库默认不用子智能体，所以按单会话方式跑，报告第一行要写明 `DEGRADED: single-context`。
- 它在站点目录下写的 `PRODUCT.md`、`.impeccable/config.json`、`.impeccable/surfaces/` 要提交；`.impeccable/` 里的运行时目录自己带了忽略规则。
- 检查结果要人筛：它会把首屏产品示意图里的小字当成正文来报。

设计类 skill 的规则互相有冲突（比如要不要衬线、要不要编号）。定方向时以 `impeccable` 的流程为主，`frontend-design` 当对照，其余按上表的场合用。
