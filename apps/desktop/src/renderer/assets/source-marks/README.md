# Source brand marks

外部来源（渠道）的品牌标志，只用来标明「这条消息来自哪个平台」；商标归各自所有者。

- `feishu.svg`：飞书官方彩色标志，原样取自飞书桌面客户端自带的 `feishu-logo-colorful.svg`（2026-12-05），没有改几何和颜色。三块颜色：#00D6B9、#3370FF、#133C9A。
- 彩色标志保留原色，不跟主题换色；放在中性底的图标块里（见 `components/space/avatar/FeishuMark.tsx`）。没有登记的来源用通用 lucide 图标，不画近似图形。
- `claudecode.svg`、`codex.svg`：Claude Code 和 Codex 的官方彩色标志，取自 Lobe Icons 的 `claudecode-color`、`codex-color`（MIT 许可，https://github.com/lobehub/lobe-icons，2026-12-07），没有改几何和颜色。用作名册里两个固定外部引擎 Agent 的头像（见 `components/space/avatar/AgentAvatar.tsx`）；Claude Code 的图形没有底，由头像块给白底和描边，Codex 自带圆角底。
