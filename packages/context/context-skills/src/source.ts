import type { CordisContext } from "@actspace/cordis-adapter";
import type { ContextSource } from "@actspace/context-engine";
import { publish } from "@actspace/context-assembly";
import { contribute, promptSourceKey, runtimeInfo, type SourceOptions } from "@actspace/prompt/source-support";
export function createSkillsSource(options: SourceOptions): ContextSource {
  return { id: "context-skills", owner: "actspace.context-skills", order: 30, criticality: "required", fields: ["system", "supplements"],
    cacheKey: context => JSON.stringify([promptSourceKey(context), context.status.plugins["actspace.context.userMessageSeq"]]),
    get: (context, write) => {
      // A replay or retry gets the original body from the journal, even if the file is gone.
      const selected = context.status.plugins["actspace.context.userMessageSeq"] !== null && runtimeInfo(context).selectedSkillIds.length > 0;
      return contribute(options, context, "actspace.context-skills", item => item.id === "core/skills-catalog" || (selected && item.id === "core/selected-skills"), write);
    } };
}
export function apply(ctx: CordisContext): void { publish(ctx, "skills", createSkillsSource); }
