import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
export const OFFICIAL_SKILLS_VERSION = "3";
// Resolve as Node resources. A new URL asset expression is rewritten by renderer tooling.
export const officialSkillsRoot = join(dirname(fileURLToPath(import.meta.url)), "../skills");
/** The plugin-authoring docs skill (design V1-04 §6). */
export const actspaceDocsRoot = join(officialSkillsRoot, "actspace-docs");
/** Skills that teach the model to script against the bundled `actspace-python` runtime. */
export const SCRIPTING_SKILL_IDS = Object.freeze(["office-docx", "office-xlsx", "office-pptx", "pdf", "data-analysis"] as const);
