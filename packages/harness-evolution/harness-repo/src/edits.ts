import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginManifest } from "@actspace/cordis-adapter";
import { homePath } from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import type { EditFailure, EditRecord, EditTrigger } from "./contracts.js";
import { assertCopyable, copyBuiltin } from "./copy-builtin.js";
import { isGitCommandError, runGit } from "./git.js";
import { ensureRepo, harnessPaths, headOf, MAIN_BRANCH } from "./repo.js";
import { NAME_PATTERN } from "./validate.js";
import { agentProfileFile, agentTag, assertAgentId, editKey, isBaseAgent } from "./agent-layout.js";
import { copyBundlePackage, isBundleCopy, BUNDLE_COPY_PREFIX } from "./copy-bundle.js";
import { processState } from "./process-state.js";

/** The longest edit name an Agent (or the base) chooses. */
export const EDIT_NAME_MAX = 48;
/** The longest repository-wide edit key: an Agent's tag (11), a hyphen and the name it chose. */
export const EDIT_KEY_MAX = 60;

/** Where built-in sources live; needed only when `copy` is given. */
export type BuiltinSources = { sourcesRoot: string; builtinManifests: ReadonlyMap<string, PluginManifest> };

export type StartEditInput = {
  name: string;
  purpose: string;
  sessionId: string;
  /** Approved commit to undo; applied with `git revert --no-commit` when the edit is created. */
  revert?: string;
  /** Catalog ids of built-in plugins to copy (T2.4). */
  copy?: readonly string[];
  /** Bundle the copies go into. Defaults to the edit name. */
  bundle?: string;
  /** 被动修改（Harness 工程师发起）才填；主动修改不填，记录上就没有 `trigger`。 */
  trigger?: EditTrigger;
  /** The Agent whose harness is changed; absent or `main`: the base. The record, branch and worktree are named by `editKey(agentId, name)`. */
  agentId?: string;
  /** `agentId` was reserved for a base Session's edit: the Agent is created when the edit is approved. */
  growth?: boolean;
};

export type StartEditResult = {
  record: EditRecord;
  /** `true` when an edit with this name already existed and was returned as is. */
  existing: boolean;
  /** Files copied this call, relative to the worktree. */
  copied: string[];
  /** Set when `revert` stopped on a conflict; markers stay in the files. */
  failure?: EditFailure;
  nextStep: string;
};

/** Thrown for a bad edit name, a missing record and other input mistakes. Recognised by `name`. */
export class EditInputError extends Error {
  override readonly name = "EditInputError" as const;
}

export function isEditInputError(value: unknown): value is EditInputError {
  return typeof value === "object" && value !== null && (value as { name?: unknown }).name === "EditInputError";
}

export function editBranch(name: string): string {
  return `edit/${name}`;
}

export function editsDir(dataRoot: string): string {
  return homePath(dataRoot, "harnessState", "edits");
}

export function assertEditName(name: string, max: number = EDIT_NAME_MAX): void {
  if (name.length > max || !NAME_PATTERN.test(name)) {
    throw new EditInputError(`修改名 "${name}" 不合法：只能用小写字母、数字和连字符，最长 ${max} 个字符，例如 weather-tools。`);
  }
}

/**
 * Starts (or resumes) an edit: branch `edit/<name>` and worktree `worktrees/<name>/` based on the
 * current `main`, plus `EditRecord` under `<dataRoot>/harness/state/edits/<name>.json`. Calling it
 * again with the same name returns the existing record and only copies plugins not yet copied.
 */
export function startEdit(dataRoot: string, input: StartEditInput, builtin?: BuiltinSources): Promise<StartEditResult> {
  // Calls for the same edit run one after another so a repeated call never races the first.
  const key = `${dataRoot}\0${editKey(input.agentId, input.name)}`;
  const work = (editLocks.get(key) ?? Promise.resolve()).catch(() => {}).then(() => start(dataRoot, input, builtin));
  const tail = work.catch(() => {}).finally(() => { if (editLocks.get(key) === tail) editLocks.delete(key); });
  editLocks.set(key, tail);
  return work;
}

/** Per edit (data root + name), the tail of the calls queued for it; shared by every copy of this package. */
const editLocks = processState("edit-locks", () => new Map<string, Promise<unknown>>());

async function start(dataRoot: string, input: StartEditInput, builtin?: BuiltinSources): Promise<StartEditResult> {
  assertEditName(input.name);
  if (input.agentId !== undefined) assertAgentId(input.agentId);
  // The repository-wide name: an Agent's edit carries the Agent's tag, so two Agents may both have an edit called "weather".
  const key = editKey(input.agentId, input.name);
  assertEditName(key, EDIT_KEY_MAX);
  const bundle = input.bundle ?? (isBaseAgent(input.agentId) ? input.name : key);
  const bundleCopies = (input.copy ?? []).filter(isBundleCopy);
  const copy = (input.copy ?? []).filter((id) => !isBundleCopy(id));
  if (copy.length > 0) {
    if (!builtin) throw new EditInputError("这次调用带了 copy，但 Host 没有提供内置插件源码的位置。");
    assertCopyable({ sourcesRoot: builtin.sourcesRoot, builtinManifests: builtin.builtinManifests, pluginIds: copy, bundle });
  }
  const { repo } = await ensureRepo(dataRoot);
  const paths = harnessPaths(dataRoot);
  const worktree = join(paths.worktrees, key);
  const branch = editBranch(key);

  const found = await readEdit(dataRoot, key);
  let record: EditRecord;
  let failure: EditFailure | undefined;
  if (found) {
    record = found;
    if (!existsSync(worktree)) await attachWorktree(repo, worktree, branch);
  } else {
    const main = await headOf(repo);
    if (!main) throw new Error(`读不到 ${repo} 的 main 提交。`);
    const branchHead = await headOf(repo, branch);
    if (branchHead) {
      // Left over from an interrupted start: keep the branch and its work.
      if (!existsSync(worktree)) await attachWorktree(repo, worktree, branch);
    } else {
      await runGit(repo, ["worktree", "prune"]);
      await runGit(repo, ["worktree", "add", "-b", branch, worktree, MAIN_BRANCH]);
    }
    const baseCommit = branchHead ? (await runGit(repo, ["merge-base", MAIN_BRANCH, branch])).stdout.trim() : main;
    record = { schemaVersion: 1, name: key, ...(key !== input.name ? { displayName: input.name } : {}), ...(isBaseAgent(input.agentId) ? {} : { agentId: input.agentId }), ...(input.growth ? { growth: true } : {}), purpose: input.purpose, branch, worktree, baseCommit, sessionId: input.sessionId, status: "editing", ...(input.trigger?.kind === "passive" ? { trigger: input.trigger } : {}), ...(input.revert ? { revert: input.revert } : {}) };
    await writeEdit(dataRoot, record);
    if (input.revert) failure = await revertInto(worktree, input.revert);
  }

  const copied = copy.length > 0 && builtin ? (await copyBuiltin({ worktree, sourcesRoot: builtin.sourcesRoot, builtinManifests: builtin.builtinManifests, pluginIds: copy, bundle, ...(record.agentId && !isBaseAgent(record.agentId) ? { profile: agentProfileFile(record.agentId) } : {}) })).copied : [];
  // `bundle:<name>` copies a whole package of the pool under a new name and switches this Agent to the copy (see `copyBundlePackage`).
  for (const item of bundleCopies) {
    if (isBaseAgent(record.agentId)) throw new EditInputError(`${BUNDLE_COPY_PREFIX}<包名> 只用于 Agent 的修改：底座没有按 Agent 分开的启用列表。`);
    copied.push(...(await copyBundlePackage({ worktree, from: item.slice(BUNDLE_COPY_PREFIX.length), to: input.bundle ?? `${record.agentId ? agentTag(record.agentId) : ""}-${item.slice(BUNDLE_COPY_PREFIX.length)}`.replace(/^-/, ""), agentId: record.agentId!, base: MAIN_BRANCH })).copied);
  }
  return {
    record,
    existing: found !== undefined,
    copied,
    ...(failure ? { failure } : {}),
    nextStep: failure
      ? `撤销 ${input.revert} 时有冲突，冲突标记留在文件里。先在 ${worktree} 里解决冲突，再调用 plugin_edit_submit。`
      : `先读 actspace-docs 这个 skill，再只在 ${worktree} 里写文件。写完调用 plugin_edit_submit。${record.agentId && !isBaseAgent(record.agentId) ? ` 这是 ${record.agentId} 自己的修改：它的启用列表是 agents/${record.agentId}/harness.yml，它自己的文本放在 agents/${record.agentId}/context/ 下。` : ""}`,
  };
}

async function attachWorktree(repo: string, worktree: string, branch: string): Promise<void> {
  await runGit(repo, ["worktree", "prune"]);
  await runGit(repo, ["worktree", "add", worktree, branch]);
}

/** `git revert --no-commit <commit>` in the worktree. A conflict returns a `sync` failure listing the files. */
async function revertInto(worktree: string, commit: string): Promise<EditFailure | undefined> {
  try {
    await runGit(worktree, ["revert", "--no-commit", commit]);
    return undefined;
  } catch (error) {
    if (!isGitCommandError(error)) throw error;
    const conflicts = (await runGit(worktree, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").filter(Boolean);
    if (conflicts.length === 0) {
      return { stage: "sync", message: `撤销提交 ${commit} 失败：${error.stderr.trim() || error.message}`, nextStep: "确认提交 id 来自 main 的历史（plugin_history），再重新开始修改。" };
    }
    return {
      stage: "sync",
      message: `撤销提交 ${commit} 时这些文件有冲突：${conflicts.join("、")}。`,
      judgement: "这次提交之后，main 上又有提交改了同样的位置。",
      nextStep: "打开这些文件，删掉 <<<<<<<、=======、>>>>>>> 冲突标记，留下想要的内容，再调用 plugin_edit_submit。",
    };
  }
}

export async function readEdit(dataRoot: string, name: string): Promise<EditRecord | undefined> {
  assertEditName(name);
  const file = join(editsDir(dataRoot), `${name}.json`);
  try {
    const record = JSON.parse(await readFile(file, "utf8")) as EditRecord;
    if (["apply-in-place", "apply-swap"].includes(record.failure?.stage ?? "")) record.failure!.stage = "apply";
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`修改记录 ${file} 读不出来：${(error as Error).message}`);
  }
}

export async function listEdits(dataRoot: string): Promise<EditRecord[]> {
  const dir = editsDir(dataRoot);
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)).filter((name) => NAME_PATTERN.test(name)).sort();
  const records = await Promise.all(names.map((name) => readEdit(dataRoot, name)));
  return records.filter((record): record is EditRecord => record !== undefined);
}

/** Writes the record atomically (temp file + rename). */
export async function writeEdit(dataRoot: string, record: EditRecord): Promise<void> {
  const dir = editsDir(dataRoot);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${record.name}.json`);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`);
  await rename(temp, file);
}

/** Deletes the record and its review file; the worktree and branch are removed by merge/discard. */
export async function removeEdit(dataRoot: string, name: string): Promise<void> {
  assertEditName(name);
  await rm(join(editsDir(dataRoot), `${name}.json`), { force: true });
  await rm(reviewFile(dataRoot, name), { force: true });
}

/**
 * 被动修改的审阅内容，存在修改记录旁边（`<名字>.review.json`，V2-03 §5）。`commitSummary` 是提交时写的一句话，
 * 批准以后合并进 `main` 时还要用，所以一起存。
 */
export type StoredReview = { schemaVersion: 1; commitSummary: string; review: PluginEditReview };

export function reviewFile(dataRoot: string, name: string): string {
  return join(editsDir(dataRoot), `${name}.review.json`);
}

export async function readReview(dataRoot: string, name: string): Promise<StoredReview | undefined> {
  assertEditName(name);
  const file = reviewFile(dataRoot, name);
  try {
    const stored = JSON.parse(await readFile(file, "utf8")) as StoredReview;
    if (stored.schemaVersion !== 1 || typeof stored.commitSummary !== "string" || stored.review?.kind !== "plugin-edit") throw new Error("格式不对");
    return stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`审阅内容 ${file} 读不出来：${(error as Error).message}`);
  }
}

/** Writes the review atomically (temp file + rename). */
export async function writeReview(dataRoot: string, name: string, stored: StoredReview): Promise<void> {
  assertEditName(name);
  const dir = editsDir(dataRoot);
  await mkdir(dir, { recursive: true });
  const file = reviewFile(dataRoot, name);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(stored, null, 2)}\n`);
  await rename(temp, file);
}
