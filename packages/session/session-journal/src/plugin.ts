import { codecs } from "./codec.js";
import { createCoreCodecRegistry } from "./core-codecs.js";
import type { EventCodecRegistry } from "./codec-registry.js";
import { SessionJournal, type SessionJournalOptions } from "./journal.js";
import { ACTSPACE_SERVICE_DEFINITIONS, bindServiceType, getService, provideService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import type { EventCodec } from "./codec-registry.js";

export const SESSION_CODEC_HOST_PORT_ID = "actspace.host.session.codecs" as const;
/** Host 发现的插件事件 codec；Host 不提供时只用内置的。 */
export const SESSION_CODEC_HOST_PORT = serviceKey<readonly EventCodec[]>(SESSION_CODEC_HOST_PORT_ID);

/**
 * `session.journal` 下注册的对象；取用方一般只用 `registry`。
 * 只交出实例和创建函数，不交出类：插件副本带着自己的一份类，拿类来 `new` 或 `instanceof` 会对不上。
 */
export type SessionJournalService = {
  readonly registry: EventCodecRegistry;
  readonly codecs: readonly EventCodec[];
  /** 用这份服务的 `registry` 建一个日志。 */
  readonly createJournal: (options?: Omit<SessionJournalOptions, "registry">) => SessionJournal;
};
export const SESSION_JOURNAL_SERVICE = bindServiceType<SessionJournalService>(ACTSPACE_SERVICE_DEFINITIONS.sessionJournal);

export function apply(ctx: CordisContext): void {
  const discovered = getService(ctx, SESSION_CODEC_HOST_PORT);
  const localTypes = new Set(codecs.map((codec) => codec.type));
  const registry = createCoreCodecRegistry([...(discovered ?? []).filter((codec) => !localTypes.has(codec.type)), ...codecs]);
  provideService(ctx, SESSION_JOURNAL_SERVICE, Object.freeze({ registry, codecs, createJournal: (options = {}) => new SessionJournal({ ...options, registry }) }));
}
