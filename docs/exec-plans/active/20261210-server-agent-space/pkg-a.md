# 包 A：契约（步骤计划）

只改 `packages/util/shared/src/`。不跑 `git add/commit/stash/checkout`。字段含义见设计 [服务器上的 Agent 进 Space](../../../design-docs/多智能体协作/agent-space-服务器Agent.md)，这里只写放哪、叫什么。

## 1. 名册（`space/agent.ts`）

- `AgentOrigin` 加 `"server"`。
- `AgentRecord` 加可选 `server?: { readonly hostId: string }`；`AgentCreateInput` 之类的创建输入不加（服务器 Agent 不走用户创建）。
- 新导出：`SERVER_AGENT_ID_PREFIX = "agt_srv_"`、`serverAgentId(hostId: string): string`、`hostIdOfServerAgent(agentId: string): string | null`（不是这个前缀返回 `null`）。

## 2. 成员和库（`space/space.ts`、`space/common.ts`）

- `SpaceMemberLocation` 改成 `"local" | "server"`（第 14 行的注释改成说明两个值）。
- `SpaceMember` 加可选 `serverMode?: "agent" | "hand"`，注释写「只有 `location: "server"` 有」。
- `SpaceLibraryEntry` 加可选 `from?: { readonly hostId: string }`。
- `SpaceService` 接口加 `setServerMode(spaceId: string, agentId: string, mode: "agent" | "hand"): Promise<void>`。
- `space/common.ts` 的错误码联合（有 `"BUILTIN_READONLY"` 那个）加 `"SERVER_READONLY"`、`"SERVER_TOO_OLD"`、`"SERVER_IS_HAND"`。

## 3. 会话日志（`runtime-v2/core-events.ts`）

- `"request/header"` 的数据类型加两个可选字段：`engine?: { readonly id: string; readonly externalId?: string; readonly recordPath?: string }`（外部引擎已经在写，补声明；先看 `packages/external-engine/engine-runner/src/turn.ts` 写的形状，按它来）和 `remote?: { readonly hostId: string; readonly sessionId: string }`。

## 4. 协议（`host-protocol/`）

- `index.ts` 的 `HOST_METHODS` 末尾加 `"desk.reply"`、`"desk.pending"`、`"files.place"`。
- `hand.ts` 的 `HostDescribeCapabilities` 加 `readonly spaceMember?: boolean;`，注释「这台服务器能当 Space 成员：`spaceMember` 会话、`spaceContext`、`desk.*`、`files.place`。」
- 新文件 `desk.ts`，`index.ts` 里 `export * from "./desk"`：

```ts
export type DeskCallMethod = "space.message" | "space.board" | "space.boardUpdate" | "space.receiveFile";
export type DeskCall = {
  readonly callId: string;
  /** 发起调用的远程会话。 */
  readonly sessionId: string;
  readonly method: DeskCallMethod;
  readonly params: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly expiresAt: string;
};
export type DeskReplyParams =
  | { readonly callId: string; readonly result: unknown }
  | { readonly callId: string; readonly error: { readonly code: string; readonly message: string } };
export type DeskPendingResult = { readonly calls: readonly DeskCall[] };
/** `space.receiveFile` 的参数：服务器先把文件做成快照，电脑用 `artifacts.read` 读。 */
export type DeskReceiveFileParams = { readonly artifactId: string; readonly name: string; readonly size: number; readonly sha256: string; readonly description?: string };
export type FilesPlaceParams = { readonly uploadId: string; readonly sessionId: string; readonly name: string };
export type FilesPlaceResult = { readonly path: string };
/** `sessions.create` 的可选参数。 */
export type SessionSpaceMember = { readonly spaceId: string; readonly spaceName: string };
/** `tasks.submit` 的可选参数，每轮带。 */
export type SpaceTurnContext = { readonly system: string; readonly notices?: string };
export const DESK_CALL_TIMEOUT_MS = 60_000;
```

- `events.ts`：Host 事件的 `kind` 联合（找 `"approvals"`、`"hand-tools-changed"` 所在的类型）加 `{ readonly kind: "desk-calls"; readonly calls: readonly DeskCall[] }`。
- 给 `DeskReplyParams`、`FilesPlaceParams`、`SessionSpaceMember`、`SpaceTurnContext` 各写一个解析函数（`parseDeskReplyParams` 等），用 `index.ts` 里现成的 `stringParam` / `isRecord`，不合法抛 `HostRequestError`。`SpaceTurnContext.system` 上限 64 KiB，`notices` 上限 16 KiB；`name` 不许含 `/`、`\`、`\0`、不许是 `.` 或 `..`。

## 5. 桌面端接口

- `runtime-v2/fixed-renderer.ts` 的通道表（`addSpaceMember` 那里）加 `setSpaceServerMode: "runtime-v2:fixed-renderer:set-space-server-mode"`。
- `ipc/space.ts` 加 `export type SpaceServerModeRequest = { readonly spaceId: string; readonly agentId: string; readonly mode: "agent" | "hand" };`
- `desktop-bridge/contract.ts` 的 `spaces` 里 `addMember` 后面加 `setServerMode: invoke<S.SpaceServerModeRequest, S.SpaceCallResult<void>>(CH.setSpaceServerMode)`。照着 `addMember` 的写法查 preload、guards 有没有按通道表自动生成的白名单；要手工登记的地方在 `packages/util/shared/` 里就一起登记，在 `apps/desktop/` 里的不动，写进报告。

## 6. 测试

在 `packages/util/shared/src/` 现有测试目录里（找 `host-protocol` 相关的测试文件放一起）加：

- `serverAgentId("h1") === "agt_srv_h1"`，`hostIdOfServerAgent("agt_srv_h1") === "h1"`，`hostIdOfServerAgent("agt_x") === null`。
- 四个解析函数：合法输入原样返回；`system` 超长、`name` 为 `..`、`name` 含 `/`、缺 `callId`、`result` 和 `error` 都没有时抛 `HostRequestError`。
- `HOST_METHODS` 含三个新方法。

## 7. 验证

```bash
pnpm --filter @actspace/shared typecheck
pnpm --filter @actspace/shared test
pnpm --filter @actspace/desktop typecheck   # 只看有没有因为新字段报错；报错写进报告，不去改 apps/desktop
```

预期：前两条通过。第三条如果因为联合类型变宽在 `apps/desktop` 报错，列出文件和行号。

## 报告

改了哪些文件；第 5 步里 `apps/desktop` 需要别的包补登记的地方；第 7 步第三条的结果。
