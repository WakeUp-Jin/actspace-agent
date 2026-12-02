# 手机端（V2）

## 目标

做完 [Web / PWA 客户端规范（手机端）](../../../design-docs/frontend/front-web-pwa客户端规范.md) 的全部内容：

- 服务器上的 Agent 允许任何网页来连（`allowedOrigins: ["*"]`），靠配对码和设备凭证挡人。
- `apps/web` 改成手机端：同时连多台服务器，发指令、看回复、审批；界面换成「甲 延续桌面端」，审批卡用「甲-3」。
- 开发部署脚本：本机打包，scp 到服务器安装 Agent；网页构建后传到服务器，用静态服务提供。

## 范围

- 包含：规范第 2–11 节。
- 不包含：
  - 推送通知、Service Worker 在 http 下的替代方案、https 部署。
  - 给 Host 加会话摘要字段（列表第二行只用已有数据）。
  - 发布到官方 npm。
  - 桌面端的任何改动。
  - V1 剩下的验收（`docs/todo.md`）。

## 背景

- 每个执行者先读：
  - `AGENTS.md`；
  - 规范全文，尤其是第 4–7 节和第 12 节的决定；
  - 本计划的「约束」「接口」；
  - `docs/ORCHESTRATION_GUIDE.md`。
- 改网页的执行者（B、C）还要读：
  - `docs/design-docs/frontend/front-新功能开发清单.md`；
  - `front-视觉token规范.md`。
- 界面方向看三份 demo，只看选中的方向：
  - `mobile-client-demo.html` 的「甲 延续桌面端」九屏；
  - `mobile-approval-demo.html` 的「甲-3」；
  - `mobile-multi-server-demo.html` 全部四屏。
- 协议用法：`docs/design-docs/agent-plugin-runtime/agent-host-guide.md`。

## 约束

- **不分期。** 每个包把自己那部分全部做完。
- **接口只有一处。** 网页多服务器的接口以下面「接口」一节为准。B 照它实现，C 照它使用。要改的话停下来，报给主会话。
- **协议不变。** 不加 Host 方法、事件、字段，协议号不升。
- **去掉的功能直接删。** 规范第 2 节「不做」里的功能，代码、样式、测试一起删，不留开关。
- **构建要拿锁。** `pnpm install`、`pnpm build`、`pnpm build:deps`、`pnpm build:web`、`pnpm release:agent-cli` 一律用 `tmp/mobile-web/locked.sh <命令>` 跑。这个脚本由主会话建好。
- **联网命令先设代理。** `export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 all_proxy=socks5://127.0.0.1:7897`。
- **服务器。**
  - 只用 ssh 别名 `EV2`，不读、不复制私钥。
  - `EV` 是用户日常用的机器，这份计划不碰它。
- **执行者的规则。**
  - 不提交、不推送、不改本计划。
  - 别人的文件报错不修，过一会儿重跑一次；还错就写进报告。

## 风险

| 风险 | 怎么应对 |
|---|---|
| B 改了 `sessions/` 的签名，C 动手前 `apps/web` 的 typecheck 不过 | 正常。B 只要求 `connection/`、`sessions/` 自己的测试和类型干净，页面里的报错留给 C |
| 浏览器后台时断开 WebSocket，回前台后审批没刷新 | B 在恢复连接后重新 `host.observe`，用快照整体替换审批和运行状态；B 的测试覆盖 |
| 本地包安装时，npm 仍去 registry 解析平台子包 | A 一次 `npm install` 同时传主包和平台子包两个 tgz；在 EV2 上实际装一遍验证 |
| 明文连接，测试时在 EV2 放了模型 key | 验收完成后删 key、停服务，见 [acceptance.md](acceptance.md) 最后一节 |

## 工作包

| 包 | 做什么 | 能改的范围 | 依赖 | 写法 | 执行者 |
|---|---|---|---|---|---|
| A 服务器端和部署脚本 | 规范 4.1、4.3；安装脚本本地包模式；部署说明 | 见 [a-server.md](a-server.md) 的「能改的文件」 | 无 | 步骤，见 [a-server.md](a-server.md) | Codex（`gpt-6.1-sol`，推理 high） |
| B 网页连接与数据层 | 规范第 5 节，以及 6–7 节的数据部分；实现下面的「接口」 | `apps/web/src/connection/`、`apps/web/src/sessions/`、`apps/web/src/test/helpers/` | 无 | 分工 | Codex（`gpt-6.1-sol`，推理 xhigh） |
| C 网页界面 | 规范 6–10 节的界面部分；把页面接到新接口上 | `apps/web/src/{app,pages,ui,styles,pwa}/`、`apps/web/src/main.tsx`、`apps/web/src/test/app.test.tsx`、`apps/web/index.html`、`apps/web/public/` | B | 分工 | Opus（`opus-worker`） |
| D 验收 | 浏览器逐项检查；在 EV2 上真实部署后逐项检查 | 只写 `tmp/mobile-web/acceptance/` | A、B、C | 步骤，见 [acceptance.md](acceptance.md) | Codex（`gpt-6.1-sol`，推理 high） |

**批次：**

1. 第一批：A、B 并行。两个包的文件不重叠。
2. 第二批：C。
3. 第三批：D。发现的问题交回原来那个包的执行者修，修完再验一遍。
4. 收尾：主会话做。
   - 写 history；规范状态改成「V2 已实现」。
   - 删三份 demo 和本计划，去掉索引里的对应行。
   - 开 PR。

**为什么这样分：**

- 网页的数据层和界面分开：B 先把多服务器连接做扎实，C 只管界面。
- 两边靠下面的「接口」对齐，不靠聊天。

### B 网页连接与数据层

- **多台服务器。**
  - 用 `HostsStore` 替换单台的 `ConnectionStore`。
  - 每台服务器一个连接，各自配对、恢复、退避重连、处理撤销和失效、处理维护状态。
  - 保留现有 `ConnectionStore` 的行为细节：4003 和 4008 的处理、`#wake` 探活、10 秒打开超时、退避序列。
  - `saveHost` 改成按 `hostId` 增加或替换。
  - `activeHostId` 删除服务器后要合理落位：落到剩下的第一台，没有服务器时为 `null`。
- **连接码。**
  - `pair` 接受连接码或「地址 + 配对码」，用 `parseConnectionCode`、`connectionCodeEndpoint`、`normalizePairCode`。
  - 手填地址补成 `ws://<地址>/rpc`。`normalizeHostUrl` 不再默认补 https。
- **审批和运行状态归到每台服务器。**
  - 每台服务器在 store 里保存 `host.observe` 得到的 `approvals` 和 `running`，事件来了就更新。
  - 重连后用新快照整体替换。
  - `pendingApprovals` 汇总所有服务器的待审批请求，按请求时间排序。
  - 会话列表只拉当前服务器（`sessions.list`，`sessions-changed` 时 300ms 去抖重拉）。
- **会话相关的 hook 都带 `hostId`。**
  - 包括观察、输入框、审批决定、未读。
  - 未读记录的 key 带上 `hostId`。
- **输入框控制器。**
  - 删掉 `setMode` 和推理强度。
  - 加 `setModel(modelId | null)`：`null` 表示跟随服务器，走 `tasks.command configure`。
  - 加 `setPermissionMode(mode)`：走 `sessions.update`，`CONFLICT` 时重取 revision 再试一次。
- **新建会话。**
  - `createSessionWithMessage(hostId, text)`：`sessions.create` 用 `host.describe().workspaces[0]`，然后 `tasks.submit`。
  - 返回 `sessionId`，或带原因的错误。
- **删除。**
  - `output-download.ts`、`turn-output-files.ts`、`usage-format.ts`、`model-options.ts`、`create-session.ts` 及它们的测试。
  - `splitSessions`，以及 `turn-model` 里的 `turnChanges`、`turnUsage`。
  - 页面里因此出现的报错留给 C。
- **测试助手。**
  - 重写 `test/helpers/fake-host.ts`、`fake-session.tsx`，支持多台假服务器。
- **验证：**

  ```
  pnpm --filter @actspace/web exec vitest run src/connection src/sessions
  pnpm --filter @actspace/web exec tsc --noEmit 2>&1 | grep -v "src/\(pages\|app\|pwa\)/\|src/main.tsx" | grep error  # 期望为空
  pnpm lint
  ```

  新测试覆盖：
  - 两台服务器同时连上；一台断线重连时另一台不受影响。
  - 一台被撤销（4003）后只有它变成 `revoked`，凭证被清。
  - 同一 `hostId` 再配对，替换旧记录。
  - 删除当前服务器后，`activeHostId` 落到剩下的第一台。
  - 连接码解析成功和失败两种情况。
  - `pendingApprovals` 跨服务器汇总并排序；审批处理后从汇总里消失。
  - 重连后审批用新快照整体替换。
  - `describe().role === "hand"` 时 `role` 为 `"hand"`。
  - `setPermissionMode` 遇到 `CONFLICT` 重试一次。
  - `createSessionWithMessage` 两步中任何一步失败都返回原因。

### C 网页界面

- **页面。**
  - 按规范第 6、7 节重做：连接页、会话列表（服务器胶囊、汇总行、底部新建输入框）、会话页、输入框和小菜单、审批卡、审批底部面板、服务器切换面板、设置和服务器详情。
  - 只当「手」的服务器、断线、撤销的显示，按规范第 4.2、5 节做。
- **审批组件。**
  - 甲-3 卡片在对话里和底部面板里共用一个组件。
  - 面板一次一个，可以关掉；有新的审批进来时再弹出。
  - 「去会话」先切服务器，再打开会话。
- **路由。**
  - 会话地址带上 `hostId`。
  - 打开不存在的服务器或会话时，回到列表。
- **视觉。**
  - 删掉轻玻璃（`--web-glass*`、`backdrop-filter`），换成甲：发丝边框、灰阶分层、墨色主按钮。
  - token 只用 `--act-*`，以 `apps/web/src/styles/tokens.css` 为准；浅色深色都做。
- **删除。**
  - 规范「不做」里的页面和组件：`OutputFiles`、`UsageSheet`、`PlusSheet`、`ModelSheet` 的推理强度部分、`ArchivedToggle`、`DiffCard`、`NewSessionPanel` 的选工作区和模型，以及它们的测试。
- **PWA 和 CSP。**
  - Service Worker 只在 `window.isSecureContext` 时注册；http 下不注册，也不显示「有新版本」提示。
  - CSP 用 `index.html` 里的 `<meta http-equiv="Content-Security-Policy">` 写，静态服务器不用配：`default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'`。
- **错误文案。**
  - 按规范第 5 节的表改 `pages/connect/connect-errors.ts` 和它的测试。
  - 不再提 `allowedOrigins` 和 HTTPS。
- **验证：**

  ```
  pnpm --filter @actspace/web typecheck
  pnpm --filter @actspace/web test
  tmp/mobile-web/locked.sh pnpm build:web
  pnpm check:frontend-tokens
  pnpm check:frontend-theme
  pnpm lint
  ```

  再用 `pnpm dev:web` 加两个本地 Host（`host serve --mock`，见 `apps/web/README.md`），在 390×844 下浅色、深色各截图九屏，和 demo 对照。截图存 `tmp/mobile-web/c-shots/`。

## 接口

B 在 `apps/web/src/connection/hosts-store.ts` 和 `use-hosts.ts` 里实现，C 只用这里列出的东西。类型字段可以加，不能改名、删除。

```ts
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import type { HostRole } from "@actspace/shared/host-protocol";

export type HostStatus = "connecting" | "ready" | "reconnecting" | "revoked" | "unauthenticated" | "failed";

export type HostView = {
  readonly hostId: string;
  readonly name: string;             // 用户改过的名字，默认 describe().hostName
  readonly address: string;          // 显示用 "43.142.183.224:4317"
  readonly url: string;              // ws://…/rpc
  readonly deviceName: string;
  readonly pairedAt: string;
  readonly status: HostStatus;
  readonly maintenance: boolean;
  readonly retryAt: number | null;   // 下次重连时间
  readonly lastConnectedAt: string | null;
  readonly error: string | null;     // 已经是给人看的中文原因
  readonly description: HostDescription | null;  // 断线时保留上次的；含 role、hostName、models、defaultModel、workspaces
  readonly role: HostRole | null;
  readonly running: ReadonlySet<string>;                            // sessionId
  readonly approvals: ReadonlyMap<string, readonly ApprovalRequest[]>; // sessionId → 待审批
};

export type PendingApproval = { readonly hostId: string; readonly hostName: string; readonly sessionId: string; readonly request: ApprovalRequest };

export type HostsState = {
  readonly activeHostId: string | null;
  readonly hosts: readonly HostView[];           // 按添加顺序
  readonly pendingApprovals: readonly PendingApproval[]; // 全部服务器，按请求时间先后
};

export type PairInput = { readonly connectionCode: string } | { readonly address: string; readonly code: string };

export class HostsStore {
  getState(): HostsState;
  subscribe(listener: () => void): () => void;
  start(): void;                                          // 连上所有存下的服务器
  pair(input: PairInput, deviceName: string): Promise<string>; // 返回 hostId，并设为当前；失败抛 { message: string }
  setActive(hostId: string): void;
  rename(hostId: string, name: string): void;
  remove(hostId: string): void;                           // 断开、删本地记录
  reconnect(hostId: string): void;                        // 立即重连一次
  connectionOf(hostId: string): HostConnection | null;    // 已就绪的连接
  reportError(hostId: string, error: unknown): void;
  dispose(): void;
}

// use-hosts.ts
export const HostsContext: React.Context<HostsStore | null>;
export function useHostsStore(): HostsStore;
export function useHosts(): HostsState;
export function useActiveHost(): HostView | null;
export function useHost(hostId: string): HostView | null;

// sessions/：所有 hook 第一个参数是 hostId
useSessionList(hostId)          // → { sessions, error, refresh }
useSessionObservation(hostId, sessionId)
useComposer(hostId, sessionId)  // 控制器有 send / stop / cancel / setModel / setPermissionMode
useApprovalDecision(hostId, sessionId, requestId)
createSessionWithMessage(store, hostId, text): Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>
isUnread / markSeen / useSeen：参数加 hostId
```

## 进度记录

- 2026-12-02：设计规范确认，计划写好，用户确认；夜间模式开始执行，派第一批 A、B。
- 2026-12-03：A 完成并提交（EV2 试装通过，服务已停）。
- 2026-12-03：B 完成并提交；派 C。
- 2026-12-03：C 完成并提交；派 D（Codex 验收）。
- 2026-12-03：D 完成：通过 33 / 不通过 0 / 没覆盖 1；初测问题（http 下发送、深路径刷新、点击区、文档链接）主会话修复后复验通过。EV2 服务已停、key 已删。写完执行摘要和 history，开 PR；删除计划和 demo 等用户看过执行摘要。

## 决策记录

- 2026-12-02 用户确认分包：A 用 Codex high；B 用 Codex xhigh，接口在计划里写定；C 用 Opus；D 用 Sonnet。
- 2026-12-02 用户建议验收改用 Codex：D 的执行者从 Sonnet 改成 Codex（`gpt-6.1-sol`，推理 high）。
- 2026-12-02 用户要求执行过程中按需提交：每个包审过、检查通过后由主会话提交一次，执行者仍不提交。
- 2026-12-02 审 A 时改：`scripts/dev-deploy.mjs` 直接调 `pnpm` 构建，不依赖 `tmp/mobile-web/locked.sh`。锁只是本计划并行执行时的临时约定，脚本要在计划结束后继续能用。
- 2026-12-03 审 C：权限模式文案以桌面端 `permissionModeLabel` 为准（自动 / 替我审批 / 完全权限），规范 6.3 跟着改；开发服务器去掉 CSP meta（只在 `vite dev`）。
- 三份 demo 在实现期间只作参考，验收后一起删除，不另外合并。
