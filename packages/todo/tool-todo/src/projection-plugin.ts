import { getService, type CordisContext } from "@actspace/cordis-adapter";
import { SESSION_PROJECTION_SERVICE } from "@actspace/session-projection";
import { todoProjectionContributor } from "./projection.js";

export type TodoProjectionConfig = {
  /** Set on a Harness copy: the Harness holding this registration. Absent on a Host row. */
  readonly harnessId?: string;
};

/**
 * The history projection lives on the shared `session.projection`, which outlives every Harness: each Harness copy
 * holds the one contributor id while it is mounted, so two Harnesses do not collide and a swap of generations leaves
 * the projection in place. Nothing is kept at module level.
 */
export function apply(ctx: CordisContext, config: TodoProjectionConfig = {}): void {
  const projection = getService(ctx, SESSION_PROJECTION_SERVICE);
  if (!projection) throw new Error("Todo projection requires session.projection.");
  const unregister = projection.registerContributor(todoProjectionContributor, config.harnessId === undefined ? undefined : { harnessId: config.harnessId });
  ctx.effect?.(() => unregister, "todo-projection");
}
