import type { ContextSource } from "@actspace/context-engine";
import type { ContextTextGetter, SpaceService } from "@actspace/shared";
import type { ToolSpaceService } from "./service-keys.js";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
import { renderSpaceContext, resolveText, textId } from "./texts.js";
import { SPACE_TOOL_NAMES } from "./gate.js";

/** One source per Agent scope; the context engine deduplicates unchanged supplements and restores them after compaction. */
export function createSpaceSource(
  service: ToolSpaceService,
  spaces: Pick<SpaceService, "sessionContext">,
  getText?: ContextTextGetter,
): ContextSource {
  let version: number | undefined,
    text = "";
  const names = new Set(Object.values(SPACE_TOOL_NAMES).flat());
  return {
    id: "space",
    owner: TOOL_SPACE_PLUGIN_ID,
    order: 1000,
    criticality: "required",
    fields: ["system", "supplements", "tools"],
    get: (context, write) => {
      const plan = service.planFor(context.request.sessionId),
        info = spaces.sessionContext(context.request.sessionId);
      const allowed = new Set(info && !info.archived ? plan.tools : []);
      // Tool registry belongs to a Harness; filter per request so ordinary sessions receive zero Space tools.
      write({ tools: context.content.tools.filter((tool) => !names.has(tool.name) || allowed.has(tool.name)) });
      if (!plan.active || !info) return;
      if (version !== info.version) {
        version = info.version;
        text = renderSpaceContext(info, getText);
      }
      const id = `space-${info.role}`;
      write({
        system: {
          sections: [
            {
              id,
              owner: TOOL_SPACE_PLUGIN_ID,
              order: 4900,
              content: resolveText(info.role, {}, getText),
              entry: { id: textId(info.role) },
            },
          ],
          modelFacts: [],
        },
        supplements: [{ id: "space-info", owner: TOOL_SPACE_PLUGIN_ID, text, sourceEventSeq: -1, afterEventSeq: -1 }],
      });
    },
  };
}
