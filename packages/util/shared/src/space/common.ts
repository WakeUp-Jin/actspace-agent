/**
 * Space V1 的共用词汇：id 规则、角色、会话归属、错误。设计见 docs/design-docs/多智能体协作/（V1-01 到 V1-06）。
 * 只有类型、常量和两个小的错误类，没有 Node 依赖：第二版经 Host 协议传同样的数据时，这些类型不用重写。
 */

/** 可 JSON 序列化的值。订阅的过滤条件、回信地址这类「只有来源自己看得懂」的数据用它。 */
export type SpaceJsonValue = null | boolean | number | string | readonly SpaceJsonValue[] | { readonly [key: string]: SpaceJsonValue };

export type Unsubscribe = () => void;

/** 官方底座和协调 Agent 的 harness id（README 共同契约第 1 条）。名册里的 Agent 的 harness id 就是它的 agentId。 */
export const BASE_AGENT_ID = "main" as const;
export const AGENT_ID_PREFIX = "agt_" as const;
export const SPACE_ID_PREFIX = "spc_" as const;

export function isAgentId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(AGENT_ID_PREFIX) && value.length > AGENT_ID_PREFIX.length;
}

export function isSpaceId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(SPACE_ID_PREFIX) && value.length > SPACE_ID_PREFIX.length;
}

/** Space 里一条会话的角色。 */
export type SpaceRole = "coordinator" | "worker";
export const SPACE_ROLES: readonly SpaceRole[] = Object.freeze(["coordinator", "worker"]);

/**
 * 会话文件头的可选字段 `space`（不可变，README 共同契约第 3 条）。有它的会话不出现在普通会话列表里。
 * 写入和读取由会话包做，这里只定形状。
 */
export type SessionSpaceRef = {
  readonly spaceId: string;
  readonly role: SpaceRole;
  /** Only visiting workers carry the immutable assignment made by the Space owner. */
  readonly binding?: import("../host-protocol").MemberBinding;
};

/**
 * 可变记录 `session/agent-set` 的内容（共同契约第 2 条）。`null` 表示回到底座。
 * 会话投影上对应的只读字段是 `ownerAgentId?: string`：没有记录、或最后一条是 `null`，投影上就没有这个字段。
 */
export type SessionAgentSetData = { readonly ownerAgentId: string | null };

/** 新建会话入参多出的两个可选项（共同契约第 4 条）：`agentId` 写成第一条 `session/agent-set`，`space` 写进文件头。 */
export type SessionOwnershipInput = { readonly agentId?: string; readonly space?: SessionSpaceRef };

/** 会话摘要和列表项上多出的两个字段。 */
export type SessionOwnership = { readonly ownerAgentId?: string; readonly space?: SessionSpaceRef };

export type SpaceServiceErrorCode =
  | "NOT_IMPLEMENTED"
  | "NOT_FOUND"
  | "INVALID_ARGUMENT"
  | "CONFLICT"
  | "ARCHIVED"
  | "NOT_MEMBER"
  | "NOT_GLOBAL"
  | "BUILTIN_READONLY"
  | "SERVER_READONLY"
  | "SERVER_TOO_OLD"
  | "SERVER_IS_HAND"
  | "DELIVERY_FAILED"
  | "SOURCE_UNKNOWN"
  | "REPLY_NOT_ALLOWED"
  | "BOARD_PERMISSION_DENIED";

/** Space 相关服务统一的错误：`code` 给程序判断，`message` 写给人（也给模型）看，要写清是什么、该怎么做。 */
export class SpaceServiceError extends Error {
  readonly code: SpaceServiceErrorCode;
  constructor(code: SpaceServiceErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "SpaceServiceError";
    this.code = code;
  }
}

/** 骨架阶段的方法体：服务能装载，方法先抛这个，后面的包把它换成真实现。 */
export class SpaceNotImplementedError extends SpaceServiceError {
  readonly method: string;
  constructor(method: string) {
    super("NOT_IMPLEMENTED", `还没实现：${method}`);
    this.name = "SpaceNotImplementedError";
    this.method = method;
  }
}

export function notImplemented(method: string): never {
  throw new SpaceNotImplementedError(method);
}

/** `notImplementedService` 用的方法表：服务接口里每个方法写一项，返回 Promise 的写 `"async"`，同步返回的写 `"sync"`。少写一个方法编译不过。 */
export type NotImplementedMethods<T> = { readonly [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> ? "async" : "sync" };

/**
 * 骨架服务：按方法表造一个对象，每个方法先抛「还没实现：<前缀>.<方法名>」（异步方法返回被拒绝的 Promise）。
 * `implemented` 里放已经能用的方法（纯存取、订阅之类）。后面的包把整个函数换成真实现。
 */
export function notImplementedService<T extends object>(prefix: string, methods: NotImplementedMethods<T>, implemented: Partial<T> = {}): T {
  const service: Record<string, unknown> = {};
  for (const [name, kind] of Object.entries(methods) as [string, "async" | "sync"][]) {
    service[name] = kind === "async"
      ? () => Promise.reject(new SpaceNotImplementedError(`${prefix}.${name}`))
      : () => notImplemented(`${prefix}.${name}`);
  }
  return Object.assign(service, implemented) as T;
}
