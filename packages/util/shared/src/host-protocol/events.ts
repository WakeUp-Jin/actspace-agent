import type { ApprovalRequest } from "../runtime-v2/permission";
import type { DeskCall } from "./desk";
import type { HostHello } from "./index";
/** `host.observe` snapshot: the session-list channel. Per-session detail stays on `sessions.observe`. */
export type HostObserveSnapshot = { readonly approvals: readonly ApprovalRequest[]; readonly state: HostHello["state"]; readonly running: readonly string[] };
/** Published on the host topic only when a Session gains or loses its running Run. */
export type HostActivityEvent = { readonly kind: "activity"; readonly sessionId: string; readonly running: boolean };
/** 手的工具清单变了（`host` 主题）；收到后重新调 `hand.tools`。 */
export type { HandToolsChangedEvent } from "./hand";

/** 服务器等待电脑处理的 Space 调用（`host` 主题）。 */
export type DeskCallsEvent = { readonly kind: "desk-calls"; readonly calls: readonly DeskCall[] };
