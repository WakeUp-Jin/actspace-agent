import type { CordisContext } from "@actspace/cordis-adapter";
import type { ContextSource } from "@actspace/context-engine";
import { publish } from "@actspace/context-assembly";
import { contribute, promptSourceKey, type SourceOptions } from "@actspace/prompt/source-support";
export function createSkillsSource(options: SourceOptions): ContextSource {
  return { id: "context-skills", owner: "actspace.context-skills", order: 30, criticality: "required", fields: ["system", "supplements"],
    cacheKey: context => JSON.stringify([promptSourceKey(context), context.status.plugins["actspace.context.skillSelections"]]),
    get: (context, write) => {
      // Resolved messages leave the pending batch. Retries and forks use only the journal body.
      const selections = context.status.plugins["actspace.context.skillSelections"] as { seq: number; ids: string[] }[] | undefined;
      return contribute(options, context, "actspace.context-skills", item => item.id === "core/skills-catalog" || item.id === "core/selected-skills", write, selections);
    } };
}
export function apply(ctx: CordisContext): void { publish(ctx, "skills", createSkillsSource); }
