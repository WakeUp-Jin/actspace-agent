/** Process-wide across relocated package copies, like the Host's other coordination state. */
const key = Symbol.for("actspace.harness-commits");
const processState = globalThis as typeof globalThis & { [key]?: Map<string, string> };
const commits = processState[key] ??= new Map<string, string>();

/** Called at selection and immediately after a squash merge, before approved.json is rewritten. */
export function publishHarnessCommit(dataRoot: string, commit: string): void { commits.set(dataRoot, commit); }
/** A run reads memory only; starting a run never spawns git or reads repository history. */
export function currentHarnessCommit(dataRoot: string): string | undefined { return commits.get(dataRoot); }
