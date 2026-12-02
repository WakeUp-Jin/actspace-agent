import type { CordisContext } from "@actspace/cordis-adapter";
import { DEFAULT_CONTEXT_FILES_CONFIG, type ContextFilesConfig } from "./index.js";

export const inject = ["context.texts"];
// B implements artifact reading and registration; the batch-zero scaffold leaves requests unchanged.
export function apply(_ctx: CordisContext, _config: ContextFilesConfig = DEFAULT_CONTEXT_FILES_CONFIG): void {}
