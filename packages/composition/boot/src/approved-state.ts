import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Patch } from "@actspace/bundle";
import { homePath } from "@actspace/shared";

/** What one startup loads: an approved commit, the Host digest it was built against, and its artifacts. */
export type StartupSelection = {
  commit: string;
  hostDigest: string;
  /** Bundle name → artifact id. */
  bundles: Record<string, string>;
  /** Host entry ids that this selection replaces or disables. */
  hostEntries: string[];
  /**
   * The patches worked out when the edit was submitted (harness-repo `resolveComposition`). Operation
   * ids are `<bundle>#<n>` or `profile#<n>`, so startup can drop one bundle's operations. Absent: no
   * custom plugins on that side.
   */
  harnessPatch?: Patch;
  hostPatch?: Patch;
};

export type FallbackRecord = {
  at: string;
  scope: "bundle" | "harness" | "host";
  bundle?: string;
  commit: string;
  failure: { message: string; stack?: string; pluginId?: string };
};

/**
 * What a restart did with a pending edit, waiting to be written into the editing Session (design V1-03 §2.6). The
 * runtime delivers it once Sessions are up, then removes it.
 */
export type RestartNotice = {
  at: string;
  edit: string;
  sessionId: string;
  /** `evaluation-worse`：被动修改评估变差，退回 Harness 工程师的会话（V2-02 §4）；运行时写进会话以后还要唤醒它。 */
  status: "applied" | "apply-failed" | "restart-failed" | "merge-failed" | "evaluation-worse" | "needs-update";
  /** What the model reads, one short paragraph. */
  text?: string;
  template?: { id: string; variables: import("@actspace/shared").ContextTextVariables };
};

/** Which level the launcher used for this startup. Order of fallback: pending → approved → last-good → builtin. */
export type LaunchLevel = "pending" | "approved" | "last-good" | "builtin";

export type ApprovedState = {
  schemaVersion: 1;
  /** The last approved commit. */
  approved?: StartupSelection;
  /** The last selection that started successfully. Updated only after a successful startup, never at submit. */
  lastGood?: StartupSelection;
  /** An approved edit waiting for a restart. */
  pending?: StartupSelection & { edit: string };
  /** Set before trying a selection; still present at the next startup means that attempt crashed. */
  trying?: { commit: string; startedAt: string };
  /** Commits whose start crashed the process (a `trying` mark found at the next startup); never tried again. Latest 20. */
  crashed?: string[];
  /** Most recent first is not required; callers keep at most the latest 20. */
  fallbacks: FallbackRecord[];
  /** Restart outcomes not yet written into their Session. */
  notices?: RestartNotice[];
};

export const MAX_FALLBACK_RECORDS = 20;

/** The base Harness (and the coordinator): its state is the Host-wide `approved.json`. */
export const BASE_HARNESS_ID = "main";
const AGENT_ID_PATTERN = /^agt_[A-Za-z0-9_-]{1,120}$/;

/** Throws for an id that is neither `main` nor an Agent id: it becomes a folder name, so nothing else may pass. */
export function assertHarnessId(harnessId: string): void {
  if (harnessId !== BASE_HARNESS_ID && !AGENT_ID_PATTERN.test(harnessId)) throw new Error(`Invalid harness id "${harnessId}": expected "main" or an agt_ id.`);
}

/**
 * `<dataRoot>/harness/state/approved.json` for the base (read by the launcher before any Host plugin loads), and
 * `<dataRoot>/harness/state/agents/<agentId>/approved.json` for an Agent: each Agent has its own approved, last-good,
 * pending, trying, crashed, fallbacks and notices, so one Agent's broken version never moves another's.
 */
export function approvedStatePath(dataRoot: string, harnessId: string = BASE_HARNESS_ID): string {
  assertHarnessId(harnessId);
  return harnessId === BASE_HARNESS_ID ? homePath(dataRoot, "harnessState", "approved.json") : homePath(dataRoot, "harnessState", "agents", harnessId, "approved.json");
}

/** Agent ids that have an approved-state folder, sorted. The base is not listed. */
export async function listAgentStateIds(dataRoot: string): Promise<string[]> {
  try {
    return (await readdir(homePath(dataRoot, "harnessState", "agents"), { withFileTypes: true })).filter(entry => entry.isDirectory() && AGENT_ID_PATTERN.test(entry.name)).map(entry => entry.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The state file exists but is not valid JSON or has an unknown shape. The launcher moves it aside; other readers stop. */
export class ApprovedStateCorruptError extends Error {
  override readonly name = "ApprovedStateCorruptError";
}

/** Returns an empty state when the file does not exist; throws with the path when it is unreadable (`ApprovedStateCorruptError` when corrupt). */
export async function readApprovedState(dataRoot: string, harnessId: string = BASE_HARNESS_ID): Promise<ApprovedState> {
  const path = approvedStatePath(dataRoot, harnessId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, fallbacks: [] };
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ApprovedStateCorruptError(`Approved state ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isApprovedState(value)) throw new ApprovedStateCorruptError(`Approved state ${path} has an unknown shape.`);
  return value;
}

/** Writes to a temporary file and renames it into place, so a crash never leaves half a file. */
export async function writeApprovedState(dataRoot: string, next: ApprovedState, harnessId: string = BASE_HARNESS_ID): Promise<void> {
  const path = approvedStatePath(dataRoot, harnessId);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ ...next, fallbacks: next.fallbacks.slice(-MAX_FALLBACK_RECORDS) }, null, 2)}\n`, "utf8");
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function isApprovedState(value: unknown): value is ApprovedState {
  if (value === null || typeof value !== "object") return false;
  const state = value as Partial<ApprovedState>;
  if (state.schemaVersion !== 1 || !Array.isArray(state.fallbacks)) return false;
  for (const selection of [state.approved, state.lastGood, state.pending]) if (selection !== undefined && !isSelection(selection)) return false;
  if (state.pending !== undefined && typeof state.pending.edit !== "string") return false;
  if (state.trying !== undefined && (typeof state.trying?.commit !== "string" || typeof state.trying.startedAt !== "string")) return false;
  if (state.crashed !== undefined && (!Array.isArray(state.crashed) || state.crashed.some((commit) => typeof commit !== "string"))) return false;
  if (state.notices !== undefined && (!Array.isArray(state.notices) || state.notices.some((notice) => typeof notice?.edit !== "string" || typeof notice.sessionId !== "string" || (notice.template !== undefined ? !isNoticeTemplate(notice.template) : typeof notice.text !== "string")))) return false;
  return true;
}

function isSelection(value: unknown): value is StartupSelection {
  if (value === null || typeof value !== "object") return false;
  const selection = value as Partial<StartupSelection>;
  return typeof selection.commit === "string" && typeof selection.hostDigest === "string"
    && selection.bundles !== null && typeof selection.bundles === "object" && !Array.isArray(selection.bundles)
    && Array.isArray(selection.hostEntries);
}

function isNoticeTemplate(value: unknown): value is NonNullable<RestartNotice["template"]> {
  if (!value || typeof value !== "object") return false;
  const template = value as Partial<NonNullable<RestartNotice["template"]>>;
  return typeof template.id === "string" && template.id.length > 0 && !!template.variables && typeof template.variables === "object" && !Array.isArray(template.variables)
    && Object.values(template.variables).every(item => typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item)));
}
