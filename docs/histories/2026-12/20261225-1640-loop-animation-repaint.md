## [2026-12-25 16:40] | Task: Space 头像光环不再每帧重画，补动画规范和检查

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话；调查和第一轮实测由 Sonnet 子智能体完成`
- **Base Model**: `Claude Opus 5.6`
- **Runtime**: `Claude Code（macOS）`

### 📥 User Query

> Space 下约三个成员执行时 CPU 到 400% 以上、内存几个 GB，调查并优化。确认头像光环是界面开销的主因后：改掉写法，把动画的设计规范写进 docs，并提供测试，避免以后再写出每帧重画的动画。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer、`scripts`、`docs`

**Key Actions:**

- **光环**：由循环改 `conic-gradient` 的角度（`@property`）换成外层裁边、里层 `transform: rotate()`，并用 `steps(29)` 降到每秒约 12 格（用户看过连续、逐格、不转的对比 demo 后选定）；`AgentAvatar` 工作中时多一个 `.space-avatar-ring`。
- **检查**：`check:frontend-tokens` 新增循环动画规则，关键帧里只能动 `transform` / `opacity` 一类属性，扫描 desktop 和 web 的全部 CSS 与 `animate-[…]`；登记性能守卫 `loop-animations-composited`。
- **文档**：新增 `front-动画规范.md`，接到前端 README、新功能开发清单、视觉 token 规范和性能约定。

### 🧠 Design Intent (Why)

截图里 494% 的 CPU，426% 是成员自己跑的测试、构建等命令，不由 ActSpace 限制（用户定）。界面和 GPU 进程各 32% 才是 ActSpace 自己的开销，其中界面进程的主因是光环每帧重画。实测数字见动画规范 §1。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在打包版、真实 Space 会话里复测；流式输出时的界面开销没有单独量。
- **遗留**：
  - 手机端 `web-shimmer` 仍每帧重画，已登记 `docs/exec-plans/tech-debt-tracker.md`。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/avatar/AgentAvatar.tsx`
- `apps/desktop/src/renderer/styles/space.css`
- `apps/desktop/src/renderer/test/space-agent-session.test.tsx`
- `scripts/check-frontend-design-tokens.mjs`、`scripts/check-guard-data.mjs`、`scripts/perf-guards.json`
- `scripts/test/frontend-design-tokens.test.mjs`
- `docs/design-docs/frontend/front-动画规范.md` 及相关导航文档
