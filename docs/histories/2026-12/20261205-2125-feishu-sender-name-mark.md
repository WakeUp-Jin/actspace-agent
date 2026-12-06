## [2026-12-05 21:25] | Task: 飞书外部消息的发送者显示渠道名、来源图标换成飞书标志

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 接了飞书渠道后，Space 里飞书发来的消息发送者显示成一串 open_id，又长又丑也分不出是谁。现在主要是私聊在用，群聊还没用，先不搞复杂：直接显示渠道名「飞书 Agent」。头像用飞书的图标，所有出现飞书的地方都换（方案甲）。

### 🛠 Changes Overview

**Scope:** `packages/im/im-feishu`、`apps/desktop`（renderer）、Space 规范

**Key Actions:**

- **后端**：`FeishuSource.receive` 把 `sender.name` 填成渠道名（账号名）。open_id 仍在 `sender.id` 里，给 `senders` 过滤和去重用；界面和给协调 Agent 的消息只写渠道名。不调通讯录接口，不需要新权限。
- **旧记录兜底**：`externalSenderName` 遇到平台内部用户 id（`ou_`/`on_`/`oc_` 加 16 位以上）不显示。消息行换成渠道名（订阅名），动态里换成来源名。消息行的说明里，订阅名和粗体名字相同时不再重复，变成「飞书 · 外面来的」。
- **飞书标志**：新增 `FeishuMark`。最初用的是字节 IconPark `new-lark` 的单色线条版，用户指出不像飞书，改成飞书官方彩色标志（`assets/source-marks/feishu.svg`，原样取自飞书桌面客户端自带的 SVG，出处见同目录 README）。Space 的图标块对飞书改用中性底加细边，不再套警告色。Space 的来源图标块（消息行、动态、订阅提议卡）和设置里的来源图标块（设置 › 渠道、Space 订阅列表、选来源）都改用它。
- **规范**：消息流收敛 4.3、Space 界面规范动态一行、im-feishu README 同步。

### 🧠 Design Intent (Why)

现在主要是私聊在用，「分出是谁」用不上。查真名要多开飞书权限、多一次网络调用，先不做。open_id 对人没有意义，界面上一律不露。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只跑了单测，没在 Electron 里接真飞书看标志在 18px 块里的大小、深色主题下深蓝那块的对比度。
- **遗留**：以后群聊用起来、需要分人时，再考虑查通讯录拿真名（`contact:user.base:readonly`）。

### 📁 Files Modified

- `packages/im/im-feishu/src/service.ts`
- `apps/desktop/src/renderer/assets/source-marks/feishu.svg`
- `apps/desktop/src/renderer/components/space/avatar/FeishuMark.tsx`
- `apps/desktop/src/renderer/components/space/panel/SourceIcon.tsx`
- `apps/desktop/src/renderer/components/space/settings/source-meta.tsx`
- `apps/desktop/src/renderer/components/space/model/space-selectors.ts`
- `apps/desktop/src/renderer/components/space/blocks/InputRow.tsx`
- `docs/design-docs/多智能体协作/front-space-消息流收敛.md`
