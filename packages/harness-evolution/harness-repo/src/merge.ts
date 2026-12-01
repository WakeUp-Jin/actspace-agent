import { existsSync } from "node:fs";
import type { EditFailure, EditRecord } from "./contracts.js";
import { removeEdit } from "./edits.js";
import { isGitCommandError, runGit } from "./git.js";
import { harnessPaths, MAIN_BRANCH } from "./repo.js";

type Edit = Pick<EditRecord, "name" | "purpose" | "branch" | "worktree" | "sessionId">;

/** First word of the commit title (design V1-02 §2). */
export type CommitKind = "新增" | "修改" | "删除" | "回滚";
export const COMMIT_KINDS: readonly CommitKind[] = ["新增", "修改", "删除", "回滚"];
/** Only "用户要求" today; failure triggers come in the next version. */
export type CommitTrigger = "用户要求";

export type CommitFields = {
  kind: CommitKind;
  bundle: string;
  /** One sentence; line breaks are folded into spaces. */
  summary: string;
  purpose: string;
  trigger: CommitTrigger;
  /** Summary lines from the review, joined with "；". */
  changes: readonly string[];
  /** e.g. 检查通过；加载成功；下一步生效. */
  verification: readonly string[];
  session: string;
};

const FIELD_LABELS = [
  ["purpose", "目的"],
  ["trigger", "触发"],
  ["changes", "变更"],
  ["verification", "验证"],
  ["session", "会话"],
] as const;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * ```
 * <新增|修改|删除|回滚>(<插件包名>): <一句话>
 *
 * 目的: …
 * 触发: 用户要求
 * 变更: …；…
 * 验证: …；…
 * 会话: <会话 id>
 * ```
 */
export function formatCommitMessage(fields: CommitFields): string {
  const value = (key: (typeof FIELD_LABELS)[number][0]) => {
    const raw = fields[key];
    return typeof raw === "string" ? oneLine(raw) : raw.map(oneLine).join("；");
  };
  const body = FIELD_LABELS.map(([key, label]) => `${label}: ${value(key)}`).join("\n");
  return `${fields.kind}(${oneLine(fields.bundle)}): ${oneLine(fields.summary)}\n\n${body}\n`;
}

/** Parses a message written by `formatCommitMessage`; `undefined` for any other commit. */
export function parseCommitMessage(message: string): CommitFields | undefined {
  const [title = "", ...rest] = message.split("\n");
  const kind = /^(新增|修改|删除|回滚)\(/.exec(title)?.[1] as CommitKind | undefined;
  if (!kind) return undefined;
  const start = kind.length + 1;
  const end = title.indexOf("): ", start);
  if (end <= start) return undefined;
  const fields = new Map<string, string>();
  for (const line of rest) {
    const match = /^(目的|触发|变更|验证|会话): ?(.*)$/.exec(line);
    if (match) fields.set(match[1]!, match[2]!);
  }
  if (FIELD_LABELS.some(([, label]) => !fields.has(label))) return undefined;
  const list = (label: string) => fields.get(label)!.split("；").filter(Boolean);
  return {
    kind,
    bundle: title.slice(start, end),
    summary: title.slice(end + 3),
    purpose: fields.get("目的")!,
    trigger: fields.get("触发") as CommitTrigger,
    changes: list("变更"),
    verification: list("验证"),
    session: fields.get("会话")!,
  };
}

export type MergeInput = Pick<CommitFields, "kind" | "bundle" | "summary" | "changes" | "verification"> & { trigger?: CommitTrigger };

export type MergeResult =
  /** One new commit on `main`; worktree, branch and record are gone. */
  | { status: "merged"; commit: string }
  /** The branch has nothing `main` does not already have. Nothing was removed. */
  | { status: "empty"; nextStep: string }
  /** `main` could not take the branch; `main` is unchanged and the edit is kept. */
  | { status: "blocked"; failures: EditFailure[] };

/**
 * Squashes the edit branch into one commit on `main` (design V1-02 §2), then removes the worktree,
 * the branch and the record. The branch must already hold the final content (`commitWorktree`)
 * and be synced with `main` (`syncWithMain`); otherwise nothing is changed and `blocked` says why.
 */
export async function mergeEdit(dataRoot: string, edit: Edit, input: MergeInput): Promise<MergeResult> {
  const { repo } = harnessPaths(dataRoot);
  const dirty = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout.split("\0").filter(Boolean);
  if (dirty.length > 0) {
    return blocked(`仓库的 main 检出目录有没提交的改动：${dirty.map((line) => line.slice(3)).join("、")}`, "这些改动不是经过修改流程写进去的。先看清内容：要保留就放进一次修改里，不要就删掉，再合并。", repo);
  }
  try {
    await runGit(repo, ["merge", "--squash", edit.branch]);
  } catch (error) {
    await runGit(repo, ["reset", "--hard", "HEAD"]);
    if (!isGitCommandError(error)) throw error;
    return blocked(`把 ${edit.branch} 合进 main 时冲突：${oneLine(error.stderr || error.stdout)}`, "main 在这次修改开始后又变了。先同步 main（syncWithMain），解决冲突后再提交。", repo);
  }
  const staged = (await runGit(repo, ["diff", "--cached", "--name-only"])).stdout.trim();
  if (!staged) {
    await runGit(repo, ["reset", "--hard", "HEAD"]);
    return { status: "empty", nextStep: "这次修改和 main 一样，没有可合并的内容。不需要的话放弃这次修改。" };
  }
  const message = formatCommitMessage({ ...input, trigger: input.trigger ?? "用户要求", purpose: edit.purpose, session: edit.sessionId });
  await runGit(repo, ["commit", "-F", "-"], { input: message });
  const commit = (await runGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
  await removeEditGit(repo, edit);
  await removeEdit(dataRoot, edit.name);
  return { status: "merged", commit };
}

export type DiscardResult = { archiveRef: string; commit: string };

/**
 * Keeps what the worktree held as `refs/archive/<name>-<UTC time>` (design V1-02 §2), then removes the
 * worktree, the branch and the record. Unfinished merges and conflict markers are archived as they are.
 */
export async function discardEdit(dataRoot: string, edit: Edit, reason: string): Promise<DiscardResult> {
  const { repo } = harnessPaths(dataRoot);
  if (existsSync(edit.worktree)) {
    await runGit(edit.worktree, ["add", "-A"]);
    await runGit(edit.worktree, ["commit", "--allow-empty", "--no-verify", "-F", "-"], { input: `放弃 ${edit.name}: ${oneLine(reason)}\n\n目的: ${oneLine(edit.purpose)}\n会话: ${edit.sessionId}\n` });
  }
  const commit = (await runGit(repo, ["rev-parse", edit.branch])).stdout.trim();
  const archiveRef = `refs/archive/${edit.name}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
  await runGit(repo, ["update-ref", archiveRef, commit]);
  await removeEditGit(repo, edit);
  await removeEdit(dataRoot, edit.name);
  return { archiveRef, commit };
}

export type HistoryCommit = { commit: string; date: string; title: string; fields?: CommitFields };
export type ArchivedEdit = { ref: string; name: string; commit: string; date: string; title: string };
export type HarnessHistory = { commits: HistoryCommit[]; archived: ArchivedEdit[] };

/** Recent commits on `main` (fields parsed when the message has the fixed format) and archived edits, newest first. */
export async function history(dataRoot: string, limit = 20): Promise<HarnessHistory> {
  const { repo } = harnessPaths(dataRoot);
  const log = (await runGit(repo, ["log", MAIN_BRANCH, `-n${limit}`, "--format=%H%x1f%cI%x1f%B%x1e"])).stdout;
  const commits = log.split("\x1e").map((item) => item.trim()).filter(Boolean).map((item): HistoryCommit => {
    const [commit = "", date = "", message = ""] = item.split("\x1f");
    const fields = parseCommitMessage(message.trim());
    return { commit, date, title: message.split("\n")[0]!.trim(), ...(fields ? { fields } : {}) };
  });
  const refs = (await runGit(repo, ["for-each-ref", "--sort=-creatordate", `--count=${limit}`, "--format=%(refname)%1f%(objectname)%1f%(creatordate:iso-strict)%1f%(subject)", "refs/archive/"])).stdout;
  const archived = refs.split("\n").filter(Boolean).map((line): ArchivedEdit => {
    const [ref = "", commit = "", date = "", title = ""] = line.split("\x1f");
    return { ref, name: ref.replace(/^refs\/archive\//, "").replace(/-\d{8}T\d{6}Z$/, ""), commit, date, title };
  });
  return { commits, archived };
}

async function removeEditGit(repo: string, edit: Edit): Promise<void> {
  if (existsSync(edit.worktree)) await runGit(repo, ["worktree", "remove", "--force", "--force", edit.worktree]);
  await runGit(repo, ["worktree", "prune"]);
  await runGit(repo, ["branch", "-D", edit.branch], { okCodes: [1] });
}

function blocked(message: string, nextStep: string, repo: string): MergeResult {
  return { status: "blocked", failures: [{ stage: "sync", file: repo, message, nextStep }] };
}
