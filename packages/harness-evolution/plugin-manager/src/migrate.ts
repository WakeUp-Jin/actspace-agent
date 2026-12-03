import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readApprovedState, writeApprovedState, type ApprovedState, type StartupSelection } from "@actspace/boot";
import { agentProfileFile, ensureRepo, harnessPaths, headOf, INITIAL_PROFILE, MAIN_BRANCH, reserveAgentId, runGit } from "@actspace/harness-repo";
import { finishPendingEdit } from "./restart.js";

/** The name the Agent made from the pre-Agent self-written plugins gets (V1-02 §8.1); the user renames it in the roster. */
export const MIGRATED_AGENT_NAME = "我的 Agent";
export const MIGRATED_AGENT_DESCRIPTION = "升级前自进化攒下的插件和文本，从全局那一份搬来。";

/** Marker file: `<dataRoot>/harness/agent-migration.json`. */
export type AgentMigrationMarker =
  /** Begun; `agentId` is fixed so that a retry after a crash finishes the same Agent instead of making another. */
  | { readonly status: "started"; readonly agentId: string; readonly at: string }
  | { readonly status: "done"; readonly agentId: string; readonly at: string }
  /** Nothing from before the Agents to carry over; never looked at again. */
  | { readonly status: "none"; readonly at: string };

export type AgentMigrationResult =
  | { readonly status: "none" }
  | { readonly status: "already"; readonly agentId?: string }
  | { readonly status: "migrated"; readonly agentId: string }
  /** Something stopped the migration; the marker stays `started` and the next startup continues. Nothing is half-visible: the base only changes in the last step. */
  | { readonly status: "failed"; readonly error: unknown };

export function agentMigrationMarkerFile(dataRoot: string): string {
  return join(harnessPaths(dataRoot).home, "agent-migration.json");
}

export async function readAgentMigrationMarker(dataRoot: string): Promise<AgentMigrationMarker | undefined> {
  try {
    const value = JSON.parse(await readFile(agentMigrationMarkerFile(dataRoot), "utf8")) as AgentMigrationMarker;
    return value.status === "none" || ((value.status === "started" || value.status === "done") && typeof value.agentId === "string") ? value : undefined;
  } catch { return undefined; }
}

async function writeMarker(dataRoot: string, marker: AgentMigrationMarker): Promise<void> {
  const file = agentMigrationMarkerFile(dataRoot);
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(marker, null, 2)}\n`);
  await rename(temp, file);
}

export type AgentMigrationInput = {
  readonly dataRoot: string;
  /** Writes the global Worker Agent's record (the roster's `agent.json`); must tolerate being called again for the same id. */
  readonly createAgent: (input: { id: string; name: string; description: string }) => Promise<void>;
  readonly now?: () => Date;
};

/**
 * Upgrade migration (V1-02 §8.1, plan D2 item 10). The self-written plugins from before the Agents lived in the root
 * `harness.yml` and the Host-wide approved state, and applied to every Session. This turns them into one global Worker
 * Agent, 「我的 Agent」, and sends the base back to the built-in Harness:
 *
 * 1. the root profile moves to `agents/<id>/harness.yml` and the root goes back to the empty profile (one commit on `main`);
 * 2. the Agent gets its own approved state (approved, last-good), the base loses them; a `pending` edit that had not taken
 *    effect yet is ended as failed (it was written for the root profile and can no longer be merged there);
 * 3. the roster record is written;
 * 4. the marker says `done`.
 *
 * It runs once. Every step can be repeated, and the Agent id is fixed in the marker before anything changes, so a
 * start that stops half way picks up where it stopped. Before the last step the base still follows its old state, so
 * nothing half-migrated is ever shown. Sessions are not touched: they stay ordinary Sessions. `hostPatch` goes with the
 * selection and no longer takes effect (an Agent's Harness has no Host side; V1-02 §8.2). Edits still open from before
 * stay as they are.
 */
export async function migrateToMyAgent(input: AgentMigrationInput): Promise<AgentMigrationResult> {
  const { dataRoot } = input;
  const at = (input.now?.() ?? new Date()).toISOString();
  try {
    const marker = await readAgentMigrationMarker(dataRoot);
    if (marker?.status === "done") return { status: "already", agentId: marker.agentId };
    if (marker?.status === "none") return { status: "already" };
    const paths = harnessPaths(dataRoot);
    const state = await readApprovedState(dataRoot);
    const rootProfile = await legacyProfile(paths.repo);
    const carries = marker?.status === "started" || !isEmptyProfile(rootProfile) || carriesPlugins(state.approved) || carriesPlugins(state.lastGood);
    if (!carries) {
      await writeMarker(dataRoot, { status: "none", at });
      return { status: "none" };
    }
    const agentId = marker?.agentId ?? reserveAgentId();
    if (marker === undefined) await writeMarker(dataRoot, { status: "started", agentId, at });

    const commit = await moveProfile(dataRoot, agentId);
    await moveState(dataRoot, agentId, commit, input.now);
    await input.createAgent({ id: agentId, name: MIGRATED_AGENT_NAME, description: MIGRATED_AGENT_DESCRIPTION });
    await writeMarker(dataRoot, { status: "done", agentId, at: (input.now?.() ?? new Date()).toISOString() });
    return { status: "migrated", agentId };
  } catch (error) {
    return { status: "failed", error };
  }
}

/** The root `harness.yml` on `main`; the empty profile when there is no repository yet. */
async function legacyProfile(repo: string): Promise<string> {
  if (!existsSync(join(repo, ".git")) || (await headOf(repo)) === undefined) return INITIAL_PROFILE;
  try { return (await runGit(repo, ["show", `${MAIN_BRANCH}:harness.yml`])).stdout; } catch { return INITIAL_PROFILE; }
}

function isEmptyProfile(text: string): boolean {
  return text.replace(/\s+/g, "") === INITIAL_PROFILE.replace(/\s+/g, "");
}

function carriesPlugins(selection: StartupSelection | undefined): boolean {
  return selection !== undefined && (Object.keys(selection.bundles).length > 0 || selection.harnessPatch !== undefined || selection.hostPatch !== undefined);
}

/** Step 1. Returns the commit on `main` that has the Agent's profile and an empty root; the same commit again when it was already made. */
async function moveProfile(dataRoot: string, agentId: string): Promise<string> {
  await ensureRepo(dataRoot);
  const { repo } = harnessPaths(dataRoot);
  const target = agentProfileFile(agentId);
  const existing = await runGit(repo, ["cat-file", "-e", `${MAIN_BRANCH}:${target}`]).then(() => true, () => false);
  if (!existing) {
    // The checkout must be clean (anything else is a person's work and not this migration's to commit).
    const dirty = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout.split("\0").filter(Boolean);
    if (dirty.length > 0) throw new Error(`仓库的 main 检出目录有没提交的改动（${dirty.map(line => line.slice(3)).join("、")}），升级迁移先不动它；处理后下次启动继续。`);
    const root = await legacyProfile(repo);
    await mkdir(join(repo, "agents", agentId), { recursive: true });
    await writeFile(join(repo, target), root);
    await writeFile(join(repo, "harness.yml"), INITIAL_PROFILE);
    await runGit(repo, ["add", "--", target, "harness.yml"]);
    await runGit(repo, ["commit", "-m", `迁移：升级前自进化的插件搬进「${MIGRATED_AGENT_NAME}」（${agentId}），底座回到官方版本`]);
  }
  const head = await headOf(repo);
  if (head === undefined) throw new Error("迁移后读不到 main 的提交。");
  return head;
}

/** Step 2: the Agent takes the approved and last-good selections (re-pointed at the migration commit, where its profile is); the base loses them. */
async function moveState(dataRoot: string, agentId: string, commit: string, now: (() => Date) | undefined): Promise<void> {
  const base = await readApprovedState(dataRoot);
  const own = await readApprovedState(dataRoot, agentId);
  // perf-allow: one-time migration of an Agent's selection (a handful of small records), not a per-request path
  const repoint = (selection: StartupSelection | undefined) => selection === undefined ? undefined : { ...structuredClone(selection), commit };
  // Taken from the base state only while it still has them: after a restart in the middle, the Agent already has its copy.
  const approved = repoint(base.approved) ?? own.approved;
  const lastGood = repoint(base.lastGood) ?? own.lastGood;
  const next: ApprovedState = { ...own, ...(approved ? { approved } : {}), ...(lastGood ? { lastGood } : {}) };
  await writeApprovedState(dataRoot, next, agentId);
  // A `pending` edit was written against the root profile: end it as failed here (its notice reaches the Session), the base does not carry it on.
  if (base.pending !== undefined) {
    await finishPendingEdit({ dataRoot, ...(now ? { now } : {}) }, { ok: false, error: new Error("升级迁移：这次修改在升级前还没有生效，它改的全局配置已经搬走，需要在「我的 Agent」里重新提交。") });
  }
  const after = await readApprovedState(dataRoot);
  const { approved: _a, lastGood: _l, trying: _t, ...rest } = after;
  await writeApprovedState(dataRoot, rest);
}
