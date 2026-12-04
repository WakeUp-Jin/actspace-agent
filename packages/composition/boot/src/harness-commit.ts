/** Process-wide across relocated package copies, like the Host's other coordination state. */
const key = Symbol.for("actspace.harness-commits");
const processState = globalThis as typeof globalThis & { [key]?: Map<string, string> };
const commits = processState[key] ??= new Map<string, string>();
const entry = (dataRoot: string, harnessId: string): string => (harnessId === "main" ? dataRoot : `${dataRoot}\0${harnessId}`);

/** Called at selection and immediately after a squash merge, before approved.json is rewritten. `harnessId` is `main` or an Agent id. */
export function publishHarnessCommit(dataRoot: string, commit: string, harnessId = "main"): void { commits.set(entry(dataRoot, harnessId), commit); }
/** A run reads memory only; starting a run never spawns git or reads repository history. Each Agent's Harness has its own commit. */
export function currentHarnessCommit(dataRoot: string, harnessId = "main"): string | undefined { return commits.get(entry(dataRoot, harnessId)); }
/** Forgets an Agent's published commit (its Harness was unloaded or the Agent was deleted). */
export function forgetHarnessCommit(dataRoot: string, harnessId: string): void { if (harnessId !== "main") commits.delete(entry(dataRoot, harnessId)); }
