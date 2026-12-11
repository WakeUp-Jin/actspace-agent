## [2026-12-09 22:25] | Task: 新建会话页标题块去掉图标块和标题下拉

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI，macOS 本机`

### 📥 User Query

> 新建会话页「和 普通会话 ⌄ 开始」上面的灰色盒子图标很丑，普通会话没有标志就别放；标题里的下拉和运行目标行的选择器重复。用户在 demo 里选了「丙」。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer/components/space/roster`、`docs/design-docs/多智能体协作`

**Key Actions:**

- 标题块改成纯文字：普通会话只有「想做点什么？」；选了 Agent 是 48px 头像、「和 {名字} 开始」、说明。
- 标题里不再有可点的名字和 ⌄，换人只用运行目标行的选择器。
- 普通会话在选择器按钮和菜单里都不放底座图标；菜单里留出头像列宽度，名字和 Agent 对齐。删掉 `BaseTile`。
- 界面规范第 3 节同步；demo `new-session-hero-demo.html`。

### 🧠 Design Intent (Why)

普通会话是默认状态，没有自己的标志，硬放一个图标块只是占位；同一个菜单两个入口也是重复。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Electron 里的实际样子。
- **遗留**：同目录另一个会话（添加服务器）的 host 测试此刻有类型错误和失败，与本改动无关。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/roster/NewSessionAgentPicker.tsx`
- `apps/desktop/src/renderer/test/space-agent-session.test.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/new-session-hero-demo.html`
