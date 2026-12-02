import type { MessageBlock, SessionEvent } from "@actspace/shared";
import type { HandOrigin } from "@actspace/shared/host-protocol";

// 远端工具调用在哪台服务器上执行（`origin`）。
// 持久化的 `tool_result` 事件带 `payload.origin`，但 MessageBlock 没有这个字段：这里按 toolCallId 把它挂到块上，
// 工具行的服务器标签（components/messages/ServerTag.tsx）再读它。实时流的工具行没有 origin，只有代理工具名 `<前缀>__<原名>`，见 `proxyToolOrigin`。

/** 挂上 origin 的块；没有 origin 的块保持原样。 */
export type OriginTagged = { readonly origin?: HandOrigin };
export type TaggedBlock = MessageBlock & OriginTagged;

const PROXY_SEPARATOR = "__";
const TOOL_KEY = /:tool:(.+)$/;

function isHandOrigin(value: unknown): value is HandOrigin {
  if (typeof value !== "object" || value === null) return false;
  const origin = value as Record<string, unknown>;
  return typeof origin.serverId === "string" && typeof origin.serverName === "string" && typeof origin.tool === "string";
}

const originsByEvents = new WeakMap<readonly SessionEvent[], ReadonlyMap<string, HandOrigin>>();

/** toolCallId -> origin。同一份 events 只扫一次；没有远端调用时是同一个空表。 */
export function toolOriginsOf(events: readonly SessionEvent[]): ReadonlyMap<string, HandOrigin> {
  const cached = originsByEvents.get(events);
  if (cached) return cached;
  const origins = new Map<string, HandOrigin>();
  for (const event of events) {
    if (event.type !== "tool_result" || typeof event.payload !== "object" || event.payload === null) continue;
    const payload = event.payload as { toolCallId?: unknown; origin?: unknown };
    if (typeof payload.toolCallId === "string" && isHandOrigin(payload.origin)) origins.set(payload.toolCallId, payload.origin);
  }
  originsByEvents.set(events, origins);
  return origins;
}

/** 工具块的 toolCallId：持久化块的 renderKey 和实时块的 id 都是 `turn:<run>:tool:<callId>`。 */
export function toolCallIdOf(block: MessageBlock): string | undefined {
  return TOOL_KEY.exec(block.renderKey ?? block.id)?.[1];
}

/** 把事件里的 origin 挂到对应的工具块上。没有远端调用时原样返回同一个数组。 */
export function tagToolOrigins(events: readonly SessionEvent[], blocks: MessageBlock[]): MessageBlock[] {
  const origins = toolOriginsOf(events);
  if (origins.size === 0) return blocks;
  let changed = false;
  const tagged = blocks.map((block) => {
    const callId = toolCallIdOf(block);
    const origin = callId === undefined ? undefined : origins.get(callId);
    if (!origin) return block;
    changed = true;
    return { ...block, origin } as TaggedBlock;
  });
  return changed ? tagged : blocks;
}

/** 代理工具名 `<前缀>__<原名>` 拆出的 origin（没有 serverId，显示名要靠前缀在服务器列表里对上）。 */
export function proxyToolOrigin(toolName: string | undefined): HandOrigin | undefined {
  if (!toolName) return undefined;
  const index = toolName.indexOf(PROXY_SEPARATOR);
  if (index <= 0 || index + PROXY_SEPARATOR.length >= toolName.length) return undefined;
  return { serverId: "", serverName: toolName.slice(0, index), tool: toolName.slice(index + PROXY_SEPARATOR.length) };
}

/** 一个块的远端 origin：挂上的优先，其次（只有通用工具块）从代理工具名拆。 */
export function blockOrigin(block: MessageBlock): HandOrigin | undefined {
  const tagged = (block as TaggedBlock).origin;
  if (tagged) return tagged;
  return block.kind === "tool" ? proxyToolOrigin(block.toolName) : undefined;
}
