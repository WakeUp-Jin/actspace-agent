# Environment marks

评估环境三张卡片上的品牌标志（设置 › 自进化，见 `components/settings/evolution/EnvironmentCards.tsx`）；商标归各自所有者。每个文件是一张 32×32 的方形图块，带底色，界面里直接当图片用，不再套底色，也不随主题换色。

- `docker.svg`：Docker 官方鲸鱼标志，取自 Simple Icons 的 `docker`（https://simpleicons.org，2026-12-16），图形没有改，放在 Docker 蓝（#2496ed）底上，鲸鱼是白色。
- `modal.svg`：Modal 官方标志，取自 Simple Icons 的 `modal`（2026-12-16），图形没有改，放在近黑（#0b0b0b）底上，标志是 Modal 的绿色（#7fee64）。
- `daytona.svg`：Daytona 官方标志，位图取自 Daytona 官网的浅色标志（2026-12-16），原样嵌在白底里，没有重画。
- 三个图块外圈都有一圈 10% 透明度的描边，是图块自己的一部分。
