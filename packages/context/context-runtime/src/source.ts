import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import { resolveText } from "./texts.js";
import type { CordisContext } from "@actspace/cordis-adapter";
import type { Context, ContextSource } from "@actspace/context-engine";
import { publish } from "@actspace/context-assembly";
import { contribute, promptSourceKey, runtimeInfo, type SourceOptions } from "@actspace/prompt/source-support";
export function createRuntimeSource(options: SourceOptions, getText?: import("@actspace/shared").ContextTextGetter): ContextSource {
  let turn: string | undefined; let date = "";
  // Capture the same Host snapshot for the cache key and rendering, once per assembly.
  const snapshots = new WeakMap<Context, string>();
  function hostState(context: Context): string {
    if (runtimeInfo(context).mode === "chat") return "";
    const python = options.scripting?.python;
    return `; workspaceRoot=${JSON.stringify(options.workspaceRoot)}` + (python ? `; dataExtension.installed=${python.extensionInstalled()}` : "");
  }
  return { id: "context-runtime", owner: "actspace.context-runtime", order: 10, criticality: "required", fields: ["system", "supplements"],
    cacheKey: context => {
      const host = hostState(context);
      snapshots.set(context, host);
      return JSON.stringify([promptSourceKey(context), host]);
    },
    get: async (context, write) => {
      await contribute(options, context, "actspace.context-runtime", item => item.kind === "model-fact" && item.id !== "core/skills-catalog", write);
      if (turn !== context.request.turnId || !date) { turn = context.request.turnId; date = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
      const text = resolveText("message/supplement/runtime-state", { mode: runtimeInfo(context).mode, date, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, host: snapshots.get(context) ?? hostState(context) }, getText);
      write({ supplements: [{ id: "runtime-state", owner: "actspace.context-runtime", text, sourceEventSeq: -1, afterEventSeq: -1 }] });
    } };
}
export function apply(ctx: CordisContext): void {
  const texts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "context-runtime");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry));
  const getText: import("@actspace/shared").ContextTextGetter = (id, variables) => texts.get(id, variables);
  publish(ctx, "runtime", options => createRuntimeSource(options, getText));
}
