import { install, spaceCall, type Registry } from "@actspace/host-methods";

import type { createBoardService } from "./service.js";
export function registerBoardMethods(registry: Registry, board: ReturnType<typeof createBoardService>) {
  return install(registry, (on) => on("spaces.board", { spaceId: "s" }, (p) => spaceCall(() => board.read(p.spaceId))));
}
