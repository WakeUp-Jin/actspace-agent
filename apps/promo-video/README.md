# ActSpace 视频

这个目录里有两部片子，其中产品宣传片另有一个短版，短版有横屏和竖屏两个画幅。它们共用一套合成与渲染管线（横屏 1920×1080，竖屏 1080×1920，30 帧，字都在画面里，没有旁白）。画面全部由这个目录里的网页合成，逐帧渲染成 MP4；配乐用授权清楚的现成曲子。

| 片子 | 时长 | 讲什么 | 渲染 |
| --- | --- | --- | --- |
| 产品宣传片（默认） | 1 分 33 秒 | 它是什么、自进化、Space、常驻服务器、怎么用 | `render` |
| 产品宣传片的短版 | 32 秒 | 只讲三个新功能：自进化、Space、常驻服务器；发社交平台用 | `render --film short` |
| 短版的竖屏画幅 | 32 秒 | 和短版是同一份分镜，画幅换成 9:16；发抖音、视频号、小红书这类竖屏平台用 | `render --film short-vertical` |
| 《ActSpace 诞生记》 | 2 分 32 秒 | 头 176 天是怎么做出来的：第一夜、后端重写、做减法、较真 | `render --film origin` |

片子清单在 `src/films.js`。成片和配乐都不入库（`out/`、`.cache/`），需要时在本机重新生成。

## 怎么跑

需要本机装有 Chrome / Chromium 和 ffmpeg。在仓库根目录执行：

```bash
pnpm install
pnpm --filter @actspace/promo-video render                  # 产品宣传片，约 10 分钟，输出 apps/promo-video/out/actspace-promo.mp4
pnpm --filter @actspace/promo-video render --film short     # 它的短版，约 3 分半钟，输出 apps/promo-video/out/actspace-short.mp4
pnpm --filter @actspace/promo-video render --film short-vertical   # 短版的竖屏画幅，约 4 分半钟，输出 apps/promo-video/out/actspace-short-vertical.mp4
pnpm --filter @actspace/promo-video render --film origin    # 《诞生记》，约 8 分钟，输出 apps/promo-video/out/actspace-origin.mp4
```

第一次渲染会把配乐下载到 `.cache/music/`（每首约 6 MB）。调画面时不用每次都整片渲染。下面的命令默认对产品宣传片；加 `--film short`、`--film short-vertical` 或 `--film origin` 就换成另一部，预览页相应是 `?film=short`、`?film=short-vertical`、`?film=origin`，单帧导出到 `out/stills-short/`、`out/stills-short-vertical/`、`out/stills-origin/`：

```bash
pnpm --filter @actspace/promo-video music                           # 只下载配乐，预览页要用
pnpm --filter @actspace/promo-video dev                             # http://127.0.0.1:8770/?t=20 预览，可拖动时间轴
pnpm --filter @actspace/promo-video render --stills 8.2,23          # 导出这两个时刻的 PNG 到 out/stills/
pnpm --filter @actspace/promo-video render --from 20 --to 27        # 只渲染一段
pnpm --filter @actspace/promo-video render --no-audio               # 不要配乐
pnpm --filter @actspace/promo-video test                            # 各部片子的分镜表、数字滚动和混音参数的单测
```

找不到 Chrome 时用 `CHROME_PATH` 指定可执行文件；在容器里以 root 运行要加 `CHROME_NO_SANDBOX=1`。

## 产品宣传片

看完要能回答三件事：ActSpace 是什么，怎么用，为什么值得试。前 28 秒交代它是什么，中间 47 秒讲三件别处不常见的事（自进化、Space、常驻服务器），最后 19 秒是怎么开始和去哪里找它。

| 段落 | 时间 | 内容 |
| --- | --- | --- |
| 是什么 | 0:00 – 0:28 | 不存在一个能解决所有问题的 Agent → 每个问题都有它的空间 → ActSpace，会改进自己的本地 Agent 工作台 → 说出任务，看它做完 → 看得见，管得住（上下文、审批、用量） |
| 自进化 | 0:28 – 0:51 | 缺什么，它自己写：会话里缺一个工具，Agent 写成插件，你批准一次，下一步就用上 → 你休息时，它在复盘：Harness 工程师每天读历史会话，提出修改，评估通过后交给你审核 |
| Space | 0:51 – 1:04 | 你只说目标，协调 Agent 拆任务、派成员；成员各自的状态；飞书等外面来的消息；要紧的操作等你决定 |
| 常驻服务器 | 1:04 – 1:15 | 一条命令部署到 Linux 服务器，粘贴连接码连上；合上电脑，任务照常跑完，手机上收到结果 |
| 怎么用 | 1:15 – 1:23 | 下载桌面端，三步开始；也可以从源码运行 |
| 收尾 | 1:23 – 1:33 | 一句话、三个关键词、仓库和官网地址 |

### 分镜

每个分镜多长、先后顺序，都在分镜表 `src/cues.js` 里；`src/film.js` 按这张表把画面排好。每个分镜是一个对象（`duration`、入场转场、HTML），文件在 `src/scenes/`：

| 文件 | 分镜 |
| --- | --- |
| `intro.js` | 开场问题、品牌亮相（短版的开场卡也是这张品牌卡） |
| `work.js` | 说出任务，看它做完 |
| `control.js` | 看得见，管得住 |
| `evolve.js` | 自进化的两镜：缺什么，它自己写；你休息时，它在复盘 |
| `space.js` | 一队 Agent，一起把事做完 |
| `server.js` | 合上电脑，它还在干活 |
| `howto.js` | 三步开始 |
| `outro.js` | 收尾 |

除了开场、品牌和收尾，每一镜都是「左边标题和要点，右边重画的界面」这一套版式，写在 `src/scenes/shared.js` 的 `feature()` 里。

改文案只动对应的分镜文件；短版（见下面「短版」）用的是同一批文件，会跟着变。改时长动 `src/cues.js`，后面分镜的开始时间会自动顺延；时长一律写成配乐的拍数，换章节要落在曲子换段落的地方（见下面「配乐」），这一条由 `scripts/test/promo.test.mjs` 守着。

做画面时守的三条，都是从前几版的反馈里来的：

- **界面按视频尺寸重画，不放录屏和截图。** 产品截图缩进 1080p 的画面后字只有十几像素，看不清；所以右边的界面都是照着产品重画的卡片，字号不小于 22px。全片用到的图片只有品牌标志和几张 Agent 头像。
- **字和画面说同一件事。** 右边每发生一件事，左边对应的要点亮起；要点只写一行，不带解释。
- **一镜只演一个例子。** 每个功能挑一个看得懂的例子从头演到尾（缺一个工具 → 它写 → 你批准 → 用上），不罗列功能清单。

### 配乐

《The Good Times》，HoliznaCC0，专辑《Be Happy With Who You Are》，[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（公有领域，可商用，不要求署名）。来源：<https://freemusicarchive.org/music/holiznacc0/be-happy-with-who-you-are/the-good-times/>。

曲目信息、下载地址和从第几秒开始用，都写在 `src/soundtrack.js`。渲染时 `scripts/lib/soundtrack.mjs` 取出成片长度的一段，量出响度后加一个固定增益调到 -16 LUFS，后面接一个限幅器，只压加了增益会过载的峰值（不做别的动态压缩），头尾淡入淡出。

曲子是 90 拍/分，十六小节一个来回：四小节不带鼓，接十二小节带鼓。成片从它的第 2 小节用到第 37 小节之前，换章节对着曲子换段落的地方：

| 曲子 | 成片 | 画面 |
| --- | --- | --- |
| 第 5 小节，鼓进来 | 0:08 | 品牌亮相 |
| 第 17–20 小节，只剩和声，全曲最轻 | 0:40 – 0:51 | 你休息时，它在复盘 |
| 第 21 小节，鼓回来 | 0:51 | 一队 Agent 开工 |
| 第 33 小节，鼓停 | 1:23 | 收尾卡 |

这几个段落是按小节量各频段的能量得出来的（高频里有没有镲和军鼓），不是靠耳朵听的；写在 `src/soundtrack.js` 的 `sections` 里。

换曲子：

```bash
# 先试听：不改代码，直接指定本机的音频文件和从第几秒开始用
pnpm --filter @actspace/promo-video render --music ~/Downloads/another.mp3 --music-start 12
```

定下来后改 `src/soundtrack.js` 里的地址、`bpm`、`start` 和 `sections`，再对一遍上面几个落点。只用授权清楚、允许商用的曲子，并把来源和授权写在这一节。

### 短版

32 秒，只讲自进化、Space、常驻服务器三件事，发社交平台用。它不是另一套画面：三个功能就是正片里那三镜的画法，开场是品牌卡，收尾是收尾卡。所以正片改了文案或界面，短版跟着变，重新渲染一遍就行。

| 段落 | 时间 | 内容 |
| --- | --- | --- |
| 开场 | 0:00 – 0:03 | 名字和一句话从第 0 帧就在，下面一拍亮一个要讲的功能 |
| 自进化 | 0:03 – 0:11 | 缺什么，它自己写：要一个工具 → 它写成插件 → 你批准一次 → 下一步就用上 |
| Space | 0:11 – 0:19 | 说出目标 → 协调 Agent 派三位成员 → 各自的状态 → 要紧的操作等你点允许 |
| 常驻服务器 | 0:19 – 0:27 | 一条命令部署 → 电脑手机连上 → 合上电脑 → 任务照常跑完 |
| 收尾 | 0:27 – 0:32 | 一句话、三个功能、仓库和官网地址 |

和正片不一样的地方：

- **每个功能只有 8 秒。** 左边不放那句引言，要点只留和画面一一对应的三条；右边演的还是那个例子，只是快一些，Space 里不演外面来的消息。标题上面是带序号的功能名，右上角写「第几个 / 共几个」。
- **节奏是另一组数。** `src/scenes/` 里的 `evolve.js`、`space.js`、`server.js`、`outro.js` 各有 `FULL` 和 `SHORT` 两组时刻，短版用 `SHORT`。`src/short/cues.js` 定每一镜占几拍，`src/short/film.js` 定顺序。调短版的节奏只动 `SHORT`，正片不受影响。
- **配乐取同一首曲子的第 23–34 小节。** 第一拍就有鼓；每一镜从小节线开始，镜头里的点击和弹出落在拍子上；第 33 小节鼓停，正好换到收尾卡（正片的收尾卡也落在这一拍）。片头就落在鼓点上，所以不像正片那样淡入 0.3 秒，只留 0.02 秒去掉切口的爆音；画面比声音早一帧，第一下鼓完整地留在片头。这几条由 `scripts/test/short.test.mjs` 守着。

### 短版的竖屏画幅

1080×1920（9:16），发抖音、视频号、小红书这类竖屏平台用。它和横屏的短版是同一份分镜、同一段配乐、同一组时刻，只有摆法不同：片子清单里多一条 `short-vertical`，画幅写在它的 `width`、`height` 上；版式全在 `src/short/vertical.css`，规则都挂在 `#film.is-portrait` 下面，横屏的画面一个像素都不变。所以短版改了文案、界面或节奏，竖屏跟着变，重新渲染一遍就行。

竖屏平台会在视频上面盖自己的界面，画面要让开三块地方：

| 让开的地方 | 大小 | 平台放在那里的东西 |
| --- | --- | --- |
| 顶部 | 10%，192px | 系统状态栏，和「关注 / 推荐」那一排 |
| 底部 | 24%，460px | 作者名、文案、音乐、进度条 |
| 右侧 | 18%，194px，从画面一半的高度（960px）往下 | 头像、点赞、评论、收藏、转发那一列 |

这三个数是抖音、快手、视频号、小红书四家里各取最保守的一个。这几家官方的数字没有找到，出处是[一篇第三方的整理](https://www.databrush.com/article/571.html)，它自己注明是整合出来的数据、要以实测为准；右侧那一列的起点它写的是 52%–55%，这里按 50% 算。**没有在真机上量过。** 平台改了界面，或者在手机上看到有东西被挡住，改 `vertical.css` 开头的四个变量：参考线和检查跟着变，三个功能那几镜的舞台高度、字的位置和宽度也跟着变；开场卡和收尾卡是按字号把每一行凑进去的，要对着检查再调。

所以竖屏这样摆，和横屏「左边字、右边界面」不一样：

- **界面在上半，字在下半。** 右侧那一列从画面一半往下才有，上半全宽都能用，重画的界面放在那里，卡片和横屏一样大（954px 宽）；标题和要点放在下半，右边让出那一列。在手机上竖着看，一屏的宽度就是画面的 1080px，卡片上 22px 的字有横屏片子竖着看时的 1.8 倍大。
- **要点一次只显示一条。** 横屏是三条都列着，讲到哪条哪条亮；竖屏放不下三行，只显示正在讲的那一条，像字幕一样原地换。
- **品牌名和功能名排在标题上面同一行**，不放在画面顶部；「第几个 / 共几个」不写，功能名的胶囊上已经有序号。
- **底部四分之一是空的。** 那里会被平台的文案和进度条盖住，脱离平台单独看会觉得下面空。

调竖屏的版式时，用下面两样对着看。改了横屏的文案、加了卡片之后，也要跑一遍检查：

```bash
pnpm --filter @actspace/promo-video render --film short-vertical --stills 9.5,18,26 --guides   # 导出的静帧上把这三块地方涂红；预览页是 ?film=short-vertical&guides=1
pnpm --filter @actspace/promo-video exec node scripts/safe-zone.mjs                            # 逐帧查有没有字、图片、卡片落进这三块地方或超出画面，有就列出来
```

检查脚本从页面里读那四个变量，不另抄一份数字。它不算铺满画面的底色、卡片的投影和去点按钮时路过的指针。舞台里最高的一摞是「自进化」那五张卡片，已经把上半撑满（卡片之间从 22px 收到 16px，入场时升起的距离从 34px 收到 8px）；再往舞台里加东西，要先在别处省出高度。

竖屏渲染两遍，成片不一定逐字节相同：Space 那一镜里成员「工作中」的呼吸圆点，边缘的几个像素偶尔在个别帧里差几个灰度级。画面上看不出来，横屏没有见到。拿静帧逐张比对来确认「画面没变」时，这一镜对不上先重抓一遍再下结论；原因还没查清，记在 `docs/exec-plans/tech-debt-tracker.md`「产品宣传片遗留」。

## 《ActSpace 诞生记》

内容上的事都在 [ORIGIN_STORY.md](./ORIGIN_STORY.md)：故事线、从 `docs/histories/` 梳理出的关键节点、分镜表、风格、配乐怎么选的、每个数字的口径和出处。这里只说代码怎么放。

| 位置 | 内容 |
| --- | --- |
| `src/origin/film.js` | 分镜顺序 |
| `src/origin/cues.js` | 每个分镜占配乐的几小节；长度只在这里写一次 |
| `src/origin/soundtrack.js` | 配乐的地址、拍速、分段，以及小节换成秒的算法 |
| `src/origin/data.js` | 画面上的所有数字和代码量曲线 |
| `src/origin/scenes/` | 各分镜的文案和版式 |
| `src/origin/shared.js`、`src/origin/styles/` | 贯穿全片的时间轴、代码量曲线，和这部片子自己的样式 |
| `scripts/origin-stats.mjs` | 对着截止提交把 `data.js` 里的数重新数一遍 |

配乐是 Josh Woodward 的《Orbit (Instrumental Version)》（专辑《Addressed to the Stars》），一首木吉他曲，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，可商用。来源：<https://freemusicarchive.org/music/Josh_Woodward/Addressed_to_the_Stars_1995/JoshWoodward-Orbit-NoVox_1885/>。

和宣传片不同的三点：

- **配乐要署名。** 宣传片的配乐是 CC0；这一首是 CC BY，作者要求署名里留着曲名、他的名字和他的网站。片尾卡最下面一行就是署名（`src/origin/scenes/ending.js`）；发布时简介里还要加的那两行，见 ORIGIN_STORY.md 第 9 节。
- **长度按小节写，不按拍。** 这首曲子 94 拍/分，一小节 2.553 秒；成片把它从第一下扫弦用到余音收完，不剪接。分镜长度一律写成小节数，换章节对着曲子起新一句的地方，几个要紧的画面对着曲子的段落（进第二段、间奏、最响的一句）；这个对应关系由 `scripts/test/origin.test.mjs` 守着。
- **数字来自仓库自己。** `node scripts/origin-stats.mjs` 读的是 git 历史和 `docs/histories/`，需要完整的克隆。它只在更新数字时手动跑，渲染和预览都不依赖它。

## 它是怎么做出来的

- **按时刻定位，而不是录屏。** 所有动效都是普通的 CSS 动画，用 `animation-delay` 排先后。`src/timeline.js` 把它们全部暂停，再把每个动画的 `currentTime` 设成「当前时刻减去所在分镜的开始时间」。预览和渲染走同一个 `seek(t)`，所以渲染再慢也不会掉帧，同一时刻永远是同一幅画面。打字和数字滚动不是 CSS 动画，由同一个文件里的两个小驱动按时刻直接算。
- **渲染。** `scripts/render.mjs` 用无头 Chrome 打开合成页（`?render=1`），每帧先 `seek` 再截图，PNG 顺序喂给 ffmpeg 编成 H.264 + AAC。Chrome 通过 `scripts/lib/chrome.mjs` 里的一个最小 DevTools 协议客户端驱动，没有引入浏览器自动化依赖。
- **字体。** 思源宋体、思源黑体和 JetBrains Mono 随 `@fontsource-variable/*` 打包，不依赖本机字体，换机器渲染字形不变。

## 和其他目录的关系

这个目录自成一体：代码、素材、说明都在这里，合成和渲染不读取仓库里其他目录的文件，整个目录删掉或搬走都不影响别处。唯一会往外看的是 `scripts/origin-stats.mjs`，它在更新《诞生记》的数字时读 git 历史和 `docs/histories/`。目录之外只有几处登记：`pnpm-lock.yaml` 里的字体依赖、`scripts/check-package-boundaries.mjs` 的应用名单、`apps/README.md` 和 `docs/ARCHITECTURE.md` 里各一段说明，以及 `docs/histories/` 里的任务记录。

- `assets/` 里的品牌标志是从官网（`apps/site/src/assets/`）复制来的，`assets/avatars/` 里的 Space 和 Agent 头像是从桌面端（`apps/desktop/src/renderer/assets/` 下的 `space/`、`subagents/`）复制来的。那边换图后这里不会自动跟着变，要用新图就再复制一次。颜色、字体和色块舞台照着 `apps/site/DESIGN.md` 写。
- 宣传片里重画的界面是示意，里面的任务、数字和人名都是演示数据，不随产品自动更新。产品改了对应的文案或流程，要手动对一遍 `src/scenes/` 里相应的文件。
- 品牌亮相和收尾卡上的一句话「会改进自己的本地 Agent 工作台」和官网首页是同一句（2026-12-19 定的）。官网换了，`src/scenes/intro.js` 和 `src/scenes/outro.js` 要跟着换。
- 有两处写的是当前阶段的事实，变了要跟着改：`src/scenes/howto.js` 里的版本号（0.2.0 RC）和三个系统的安装包格式，以 GitHub Releases 为准；`src/scenes/server.js` 里的部署命令 `pnpm deploy:dev:agent`，是发布到 npm 之前从源码部署的办法，一行安装命令上线后要换掉（短版也演了这一条，正片和短版的两个画幅都要重新渲染）。
- 《诞生记》里的数字截到某一次提交为止，不会自己更新；要更新到新的日期，按 ORIGIN_STORY.md 最后一节做。

画面里的说法以更新日志（`docs/releases/feature-release-notes.md`）和 GitHub Releases 为准：只演已经写进更新日志的功能，界面上的字尽量用产品里的原话（「已批准 · 下一步生效」「评估通过，多做对 2 次」「等你决定」）。还没发布的东西不演，比如一行命令安装服务器 Agent。
