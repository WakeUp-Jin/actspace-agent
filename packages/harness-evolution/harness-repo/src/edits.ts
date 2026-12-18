import { existsSync } from "node:fs";
import { mkdir, realpath, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginManifest } from "@actspace/cordis-adapter";
import { homePath } from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import type { EditRecord, EditTrigger } from "./contracts.js";
import { assertCopyable, copyBuiltin } from "./copy-builtin.js";
import { runGit } from "./git.js";
import { ensureRepo, harnessPaths, headOf, MAIN_BRANCH } from "./repo.js";
import { NAME_PATTERN } from "./validate.js";
import { agentDir, agentProfileFile, agentTag, assertAgentId, editKey, isBaseAgent } from "./agent-layout.js";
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
  repo: string;
  agentDirectory: string;
};

export type CopyEditInput = { copy?: readonly string[]; bundle?: string };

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

/** The Host's own settings switch still needs a checkout. Tools only register an edit. */
export function startEdit(dataRoot: string, input: StartEditInput): Promise<StartEditResult> {
  return registerEdit(dataRoot, input, true);
}

export function registerEdit(dataRoot: string, input: StartEditInput, checkout = false): Promise<StartEditResult> {
  const key = JSON.stringify([dataRoot, editKey(input.agentId, input.name)]);
  const work = (editLocks.get(key) ?? Promise.resolve()).catch(() => {}).then(() => start(dataRoot, input, checkout));
  const tail = work.catch(() => {}).finally(() => { if (editLocks.get(key) === tail) editLocks.delete(key); });
  editLocks.set(key, tail);
  return work;
}

/** Per edit (data root + name), the tail of the calls queued for it; shared by every copy of this package. */
const editLocks = processState("edit-locks", () => new Map<string, Promise<unknown>>());

async function start(dataRoot: string, input: StartEditInput, checkout: boolean): Promise<StartEditResult> {
  assertEditName(input.name);
  if (input.agentId !== undefined) assertAgentId(input.agentId);
  // The repository-wide name: an Agent's edit carries the Agent's tag, so two Agents may both have an edit called "weather".
  const key = editKey(input.agentId, input.name);
  assertEditName(key, EDIT_KEY_MAX);
  const { repo, head } = await ensureRepo(dataRoot);
  const worktree = join(harnessPaths(dataRoot).worktrees, key);
  const branch = editBranch(key);
  const found = await readEdit(dataRoot, key);
  let record = found;
  if (!record) {
    // A migrated v1 edit can still own the branch and its drafts. A sandbox may precreate an empty directory.
    if (existsSync(join(editsDir(dataRoot), key + ".json")) || await headOf(repo, branch)) {
      throw new EditInputError("修改名已占用，已有修改记录或分支：" + branch);
    }
    if (existsSync(worktree) && (await readdir(worktree)).length > 0) {
      throw new EditInputError("修改目录已有文件：" + worktree);
    }
    record = { schemaVersion: 2, name: key, ...(key !== input.name ? { displayName: input.name } : {}), ...(isBaseAgent(input.agentId) ? {} : { agentId: input.agentId }), ...(input.growth ? { growth: true } : {}), purpose: input.purpose, branch, worktree, baseCommit: head, sessionId: input.sessionId, status: "editing", ...(input.trigger?.kind === "passive" ? { trigger: input.trigger } : {}) };
    await writeEdit(dataRoot, record);
  }
  if (checkout && !existsSync(join(worktree, ".git"))) await runGit(repo, ["worktree", "add", "-b", branch, worktree, MAIN_BRANCH]);
  return { record, existing: !!found, repo, agentDirectory: record.agentId ? agentDir(record.agentId) : "." };
}

/** A sandbox can pre-create the directory. Check the linked checkout, its root and its branch. */
export async function editHead(dataRoot: string, record: EditRecord, clean: boolean): Promise<string> {
  const { repo, worktrees } = harnessPaths(dataRoot);
  const { worktree, branch } = record;
  const head = await headOf(repo, branch);
  if (!head) throw new EditInputError('修改分支不存在：' + branch);
  if (branch !== editBranch(record.name) || worktree !== join(worktrees, record.name) || !existsSync(join(worktree, ".git"))) throw new EditInputError('修改的 worktree 不存在：' + worktree);
  const [root, common, current] = (await runGit(worktree, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--symbolic-full-name", "HEAD"])).stdout.trimEnd().split("\n");
  if (current !== "refs/heads/" + branch || !root || !common || await realpath(root) !== join(await realpath(worktrees), record.name) || await realpath(common) !== await realpath(join(repo, ".git"))) {
    throw new EditInputError(worktree + " 不是插件仓库中 " + branch + " 的 worktree。");
  }
  if (clean && (await runGit(worktree, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout) throw new EditInputError(worktree + " 有未提交的改动。");
  return head;
}

export async function copyEditFiles(dataRoot: string, record: EditRecord, input: CopyEditInput, builtin: BuiltinSources): Promise<string[]> {
  await editHead(dataRoot, record, false);
  const { worktree } = record;
  const bundle = input.bundle ?? record.name;
  const bundleCopies = (input.copy ?? []).filter(isBundleCopy);
  const copy = (input.copy ?? []).filter((id) => !isBundleCopy(id));
  if (copy.length > 0) {
    assertCopyable({ sourcesRoot: builtin.sourcesRoot, builtinManifests: builtin.builtinManifests, pluginIds: copy, bundle });
  }
  const copied = copy.length > 0 ? (await copyBuiltin({ worktree, sourcesRoot: builtin.sourcesRoot, builtinManifests: builtin.builtinManifests, pluginIds: copy, bundle, ...(record.agentId && !isBaseAgent(record.agentId) ? { profile: agentProfileFile(record.agentId) } : {}) })).copied : [];
  // `bundle:<name>` copies a whole package of the pool under a new name and switches this Agent to the copy (see `copyBundlePackage`).
  for (const item of bundleCopies) {
    if (isBaseAgent(record.agentId)) throw new EditInputError(`${BUNDLE_COPY_PREFIX}<包名> 只用于 Agent 的修改：底座没有按 Agent 分开的启用列表。`);
    copied.push(...(await copyBundlePackage({ worktree, from: item.slice(BUNDLE_COPY_PREFIX.length), to: input.bundle ?? `${record.agentId ? agentTag(record.agentId) : ""}-${item.slice(BUNDLE_COPY_PREFIX.length)}`.replace(/^-/, ""), agentId: record.agentId!, base: MAIN_BRANCH })).copied);
  }
  return copied;
}

export async function archiveOldEdits(dataRoot: string): Promise<void> {
  const directory = editsDir(dataRoot);
  if (!existsSync(directory)) return;
  const archive = homePath(dataRoot, "harnessState", "edits-v1");
  for (const file of await readdir(directory)) {
    if (!file.endsWith(".json") || !NAME_PATTERN.test(file.slice(0, -5))) continue;
    const source = join(directory, file);
    if (JSON.parse(await readFile(source, "utf8")).schemaVersion !== 1) continue;
    await mkdir(archive, { recursive: true });
    const review = reviewFile(dataRoot, file.slice(0, -5));
    const target = join(archive, file);
    if (existsSync(target)) throw new Error("旧修改记录已存在：" + target);
    // Moving the record last lets a restart finish a migration that already moved the review.
    if (existsSync(review)) {
      const targetReview = join(archive, file.slice(0, -5) + ".review.json");
      if (existsSync(targetReview)) throw new Error("旧审阅文件已存在：" + targetReview);
      await rename(review, targetReview);
    }
    await rename(source, target);
  }
}

export async function readEdit(dataRoot: string, name: string): Promise<EditRecord | undefined> {
  assertEditName(name, EDIT_KEY_MAX);
  const file = join(editsDir(dataRoot), `${name}.json`);
  try {
    const record = JSON.parse(await readFile(file, "utf8")) as EditRecord;
    if (record.schemaVersion !== 2) return undefined;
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
  assertEditName(name, EDIT_KEY_MAX);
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
  assertEditName(name, EDIT_KEY_MAX);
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
  assertEditName(name, EDIT_KEY_MAX);
  const dir = editsDir(dataRoot);
  await mkdir(dir, { recursive: true });
  const file = reviewFile(dataRoot, name);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(stored, null, 2)}\n`);
  await rename(temp, file);
}
