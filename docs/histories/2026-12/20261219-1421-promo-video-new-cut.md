## [2026-12-19 14:21] | Task: 重剪产品宣传片，加入自进化、Space 和常驻服务器

### 🤖 Execution Context

- **Agent ID**: `cursor-cloud-agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent`

### 📥 User Query

> 做一个 ActSpace 的介绍视频。现有两部片子（诞生记、产品介绍），但后来加了不少新功能：Space、自进化、持久化部署，旧视频没有展示这些优势。剪一个新版本，让人看完知道：ActSpace 是什么、怎么使用，并且想来试用。

### 🛠 Changes Overview

**Scope:** `apps/promo-video`（产品宣传片重剪；《诞生记》不动）；`docs/ARCHITECTURE.md`、`docs/exec-plans/tech-debt-tracker.md`

**Key Actions:**

- **新版成片**：93.33 秒（140 拍），1920×1080、30 帧，10 个分镜，原地替换 71 秒的旧版。顺序是「是什么 → 自进化 → Space → 常驻服务器 → 怎么用 → 收尾」。开场、品牌、一次完整任务三镜沿用旧版；旧版的三项特点（上下文看得见、执行有边界、过程有据可查）并成一镜「看得见，管得住」；「一切皆插件」并进自进化的第一镜；「接下来」一镜删除，它预告的方向现在各有一段。
- **自进化两镜**：`evolve` 演会话里的一次完整流程——用户要一个算日期差的工具，Agent 写成插件、提交、用户批准一次、下一步就调用；`engineer` 演 Harness 工程师——每天 03:00 读历史会话，带着依据和「改前 / 改后」的评估对比交给用户审核。
- **Space 一镜**：用户只写目标，协调 Agent 拆成三件事派给三位成员，成员状态各自推进；飞书消息进到 Space 由协调 Agent 回复；成员要跑数据库迁移时停下来等用户决定。
- **常驻服务器一镜**：一条命令部署到 Linux 服务器并拿到连接码，桌面端和手机连上；任务进度条匀速推进的途中桌面端合上、变成离线，进度照常走到完成，手机收到结果。
- **怎么用**：从「源码运行的终端」改成下载桌面端（0.2.0 RC，三个系统的安装包格式）加三步，源码运行留成底下一行。
- **分镜表和落点**：新增 `src/cues.js`，每个分镜占几拍只在这里写一次；`src/soundtrack.js` 补上曲子的段落（`sections`）。`scripts/test/promo.test.mjs` 守三件事：分镜首尾相接且是整拍、换章节落在曲子换段的位置、总长正好到鼓再次进来的那一拍。
- **共用版式**：`src/scenes/shared.js` 新增 `feature()`，左文右图、右边演到哪条左边哪条亮；除开场、品牌和收尾外的七镜都用它（沿用的「一次任务」一镜也改成用它，画面逐帧比对不变）。卡片样式（`cards.css`）按新分镜重写。
- **清理**：删除 `features.js`、`plugins.js`、不再使用的镜头模块（`camera.js` 及其测试、时间轴里的镜头驱动）和 `assets/space.png`；新增 `assets/avatars/` 五张头像（从桌面端素材复制）。
- **文档**：宣传片 README 重写产品宣传片一节（分镜表、文件表、三条剪法、配乐落点、当前阶段事实要跟着改的两处）；`docs/ARCHITECTURE.md` 更新素材说法；技术债登记新增「产品宣传片遗留」。

### 🧠 Design Intent (Why)

旧版只把自进化和 Space 放在最后的「接下来」里提了一句，常驻服务器当时还不存在。这三件事现在是 ActSpace 和同类产品差别最大的地方，所以新版给它们各一段，前面「是什么」压到 28 秒：一次任务的流程和「过程可控」别家也有，讲清楚就够。

每个新功能只演一个具体例子，而不是罗列能力。看的人要在十来秒里明白「这对我有什么用」，一个从头演到尾的例子（缺一个工具 → 它自己写 → 批准 → 能用了）比一屏功能点好懂，也更像在看产品本身。左边要点的句子都是结果（「合上电脑，它还在干活」），不是功能名。

界面继续按视频尺寸重画，不放截图：真实界面缩进 1080p 后正文只有十几像素，这是上一版反馈里「不清晰」的来源。重画的界面照着产品里的真实流程和原话写（「已批准 · 下一步生效」「评估通过，多做对 2 次」「等你决定」），代价是不随产品自动更新，README 里列了要手动核对的文件。

画面里的说法以更新日志和 GitHub Releases 为准。常驻服务器演的是当前真实可用的从源码部署命令，没有演还没发布的一行安装；下载写的是预发布版本 0.2.0 RC，文案说「下载桌面端，或者从源码运行」，不承诺开箱即用（macOS 包未公证）。这和上一版「能力状态不超出官网首页的标注」的口径不同：官网首页和路线图还把自进化和 Space 标成「进行中」，而更新日志从 12 月初起已经把它们作为可用功能逐条记录，用户这次也明确要求把它们当作优势来展示。三处说法的不一致登记在技术债里，等用户定口径。

时长由配乐定。这首曲子每 16 小节一个循环，前 4 小节没有鼓；成片从第 2 小节起，正好让鼓在品牌亮相时进来，间奏落在 Harness 工程师的夜间场景，鼓回来时进 Space，最后一次鼓停下来是收尾卡，片子在鼓再次进来的那一拍结束。段落位置是按频段能量量出来的，不是听出来的。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：成片只做了数值和画面检查——时长、分辨率、音视频流、响度（约 -16 LUFS）、逐秒抽帧看版式、字号和转场。配乐和画面的配合没有经过人耳试听；成片没有给目标观众看过，「看完想不想试」没有验证。重画的界面是示意，任务、数字、人名都是演示数据，没有和当前桌面端逐屏对过像素。
- **遗留**：
  - 官网首页、`docs/roadmap.md` 与宣传片对自进化和 Space 的状态说法不一致，等用户定对外口径，已登记技术债。
  - `src/scenes/server.js` 的部署命令是发布到 npm 之前的办法，`src/scenes/howto.js` 的版本号是预发布版本，发布后都要改并重新渲染，已登记技术债。
  - 《诞生记》的数字截到 2026-11-12，这次不在范围内，没有更新。

### 📁 Files Modified

- `apps/promo-video/src/{film,cues,soundtrack,timeline}.js`（删除 `camera.js`）
- `apps/promo-video/src/scenes/{shared,intro,work,control,evolve,space,server,howto,outro}.js`（删除 `features.js`、`plugins.js`）
- `apps/promo-video/src/styles/{base,scenes,cards}.css`
- `apps/promo-video/scripts/test/promo.test.mjs`（删除 `camera.test.mjs`）
- `apps/promo-video/assets/avatars/`（新增），删除 `assets/space.png`
- `apps/promo-video/README.md`
- `docs/ARCHITECTURE.md`、`docs/exec-plans/tech-debt-tracker.md`
