import { CordisContextClass, Service, getService, type CordisContext } from "@actspace/cordis-adapter";
import type { RuntimeHostDescriptor } from "@actspace/shared/runtime-v2";
import { LLM_HOST_PORT_ID, type LlmHostPort } from "@actspace/llm-service";
import { scopeOf } from "@actspace/scope";
import { RUNTIME_CORDIS_HOST_PORT } from "../service-keys.js";

export type RuntimeCordisHost = {
  readonly hostKind?: string;
  readonly descriptor?: RuntimeHostDescriptor;
  readonly services?: Readonly<Record<string, unknown>>;
  readonly onReady?: (context: CordisContext) => void | Promise<void>;
};

/**
 * Trusted Cordis entry mounted by the Host boot. It publishes only normalized
 * Host facts and the Runtime root marker; all Session, LLM, Tool, Agent and
 * Headless services are created by sibling Behaviors in the loaded tree.
 */
export async function apply(ctx: CordisContext, config: Record<string, unknown> = {}): Promise<void> {
  const host = getService(ctx, RUNTIME_CORDIS_HOST_PORT);
  if (host === undefined) throw new Error("Runtime Cordis entry requires actspace.host.");
  // Host 端口表按 id 逐项发布：表里每一项的类型由 Host 一侧构造它的地方负责，取用方再按各自的服务定义读。
  for (const [name, value] of Object.entries(host.services ?? {})) {
    if (name === LLM_HOST_PORT_ID && value && typeof value === "object" && "modelSettings" in value) {
      if (!(ctx instanceof CordisContextClass)) throw new Error("Model administration requires a Cordis context");
      provideScopedLlmPort(ctx, value as LlmHostPort);
    } else ctx.provide?.(name, value);
  }
  ctx.provide?.("actspace.runtime", Object.freeze({ hostKind: host.hostKind ?? "unknown", config: Object.freeze({ ...config }) }));
  await host.onReady?.(ctx);
}

// Cordis binds a Service getter to the requesting context. The Host and
// each Harness run the same LLM plugin, but only the global instance may
// register model methods or access the settings writer.
function provideScopedLlmPort(ctx: CordisContextClass, port: LlmHostPort) {
  class ScopedLlmPort extends Service implements LlmHostPort {
    declare ctx: CordisContextClass & CordisContext;
    readonly credentials = port.credentials;
    readonly routes = port.routes;
    get modelSettings() {
      return scopeOf(this.ctx) === undefined ? port.modelSettings : undefined;
    }
  }
  new ScopedLlmPort(ctx, LLM_HOST_PORT_ID);
}
