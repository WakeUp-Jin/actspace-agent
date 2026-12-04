import { existsSync } from "node:fs";
import { editTrigger, type EditFailure, type EditRecord } from "./contracts.js";
import { changeKinds } from "./context-review.js";
import { readRepoAt } from "./read.js";
import { reviewCommitFields } from "./review-fields.js";
import type { ContextTextGetter, EvolutionChangeKind } from "@actspace/shared";
import { removeEdit, readReview } from "./edits.js";
import { isGitCommandError, runGit } from "./git.js";
import { harnessPaths, MAIN_BRANCH } from "./repo.js";
import { sharedPackageFailures } from "./shared-packages.js";
import { isBaseAgent } from "./agent-layout.js";

type Edit = Pick<EditRecord, "name" | "purpose" | "branch" | "worktree" | "sessionId" | "trigger"> & Partial<Pick<EditRecord, "agentId" | "displayName">>;

/** First word of the commit title (design V1-02 §2). */
export type CommitKind = "新增" | "修改" | "删除" | "回滚";
export const COMMIT_KINDS: readonly CommitKind[] = ["新增", "修改", "删除", "回滚"];
/** 谁发起的：用户在对话里要求，或 Harness 工程师自己提出（被动修改，V2-01）。 */
export type CommitTrigger = "用户要求" | "Harness 工程师";
export const COMMIT_TRIGGERS: readonly CommitTrigger[] = ["用户要求", "Harness 工程师"];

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
  /** The Agent whose harness the commit changes; absent for the base. */
  agent?: string;
  rationale?: string;
  evaluation?: string;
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
  const body = FIELD_LABELS.flatMap(([key, label]) => [`${label}: ${value(key)}`, ...(key === "session" && fields.agent ? [`Agent: ${oneLine(fields.agent)}`] : []), ...(key === "changes" ? [["依据", fields.rationale], ["评估", fields.evaluation]].flatMap(([name, text]) => text ? [`${name}: ${oneLine(text)}`] : []) : [])]).join("\n");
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
    const match = /^(目的|触发|变更|依据|评估|验证|会话|Agent): ?(.*)$/.exec(line);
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
    ...(fields.has("Agent") ? { agent: fields.get("Agent")! } : {}),
    ...(fields.has("依据") ? { rationale: fields.get("依据")! } : {}),
    ...(fields.has("评估") ? { evaluation: fields.get("评估")! } : {}),
  };
}

/**
 * The roster deletes an Agent by removing `agents/<id>/` from the `main` checkout (it does not go through an edit). Those deletions
 * are the only uncommitted change the merge may find that did not come from a person: commit them first, so they do not read as
 * foreign edits. Anything else under `agents/` (or a deletion mixed with other changes) is left for the dirty check.
 */
async function commitRemovedAgents(repo: string): Promise<void> {
  const changes = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all", "--", "agents"])).stdout.split("\0").filter(Boolean);
  if (changes.length === 0 || !changes.every(line => line.slice(0, 2).includes("D") && !line.slice(0, 2).includes("?"))) return;
  const all = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout.split("\0").filter(Boolean);
  if (all.length !== changes.length) return;
  await runGit(repo, ["add", "-A", "--", "agents"]);
  await runGit(repo, ["commit", "-q", "-m", "整理：已删除的 Agent 不再保留它的配置"]);
}

export type MergeInput = Pick<CommitFields, "kind" | "bundle" | "summary" | "changes" | "verification" | "rationale" | "evaluation"> & { trigger?: CommitTrigger };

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
export async function mergeEdit(dataRoot: string, edit: Edit, input: MergeInput, options: { getText?: ContextTextGetter } = {}): Promise<MergeResult> {
  const { repo } = harnessPaths(dataRoot);
  await commitRemovedAgents(repo);
  const dirty = (await runGit(repo, ["status", "--porcelain", "-z", "--untracked-files=all"])).stdout.split("\0").filter(Boolean);
  if (dirty.length > 0) {
    return blocked(`仓库的 main 检出目录有没提交的改动：${dirty.map((line) => line.slice(3)).join("、")}`, "这些改动不是经过修改流程写进去的。先看清内容：要保留就放进一次修改里，不要就删掉，再合并。", repo);
  }
  // The shared-package rule again, now that the lock is held and `main` cannot move: another Agent may have started using a package since the submit check.
  if (!isBaseAgent(edit.agentId)) {
    const shared = await sharedPackageFailures({ dataRoot, branch: edit.branch, agentId: edit.agentId, ...(options.getText ? { getText: options.getText } : {}) });
    if (shared.length > 0) return { status: "blocked", failures: shared.map((failure) => ({ ...failure, stage: "sync" as const })) };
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
  // 触发默认跟着修改记录走：被动修改记成 Harness 工程师，其余是用户要求。
  const trigger = input.trigger ?? (editTrigger(edit).kind === "passive" ? "Harness 工程师" : "用户要求");
  const saved = await readReview(dataRoot, edit.name);
  const facts = reviewCommitFields(saved?.review, edit.purpose, editTrigger(edit).kind === "passive");
  const message = formatCommitMessage({ ...input, ...facts, trigger, purpose: edit.purpose, session: edit.sessionId, ...(edit.agentId && !isBaseAgent(edit.agentId) ? { agent: edit.agentId } : {}) });
  await runGit(repo, ["commit", "-F", "-"], { input: message });
  const commit = (await runGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
  await removeEditGit(repo, edit);
  await removeEdit(dataRoot, edit.name);
  return { status: "merged", commit };
}

export type DiscardResult = { archiveRef: string; commit: string };

/** 归档提交里额外记下的几项，历史页（`evolutionHistory`）靠它们区分「已拒绝」「已放弃」和原因。 */
export type DiscardMeta = {
  result: "已拒绝" | "已放弃";
  /** 用户拒绝时填的理由。 */
  userReason?: string;
  /** 放弃的原因类型：评估变差（Harness 工程师自己放弃）、已过期（用户放弃）。 */
  because?: "evaluation-worse" | "expired";
};

/**
 * Keeps what the worktree held as `refs/archive/<name>-<UTC time>` (design V1-02 §2), then removes the
 * worktree, the branch and the record. Unfinished merges and conflict markers are archived as they are.
 * 被动修改的归档多记触发和 `meta`（V2-03 §3.6）。
 */
export async function discardEdit(dataRoot: string, edit: Edit, reason: string, meta?: DiscardMeta): Promise<DiscardResult> {
  const { repo } = harnessPaths(dataRoot);
  if (existsSync(edit.worktree)) {
    await runGit(edit.worktree, ["add", "-A"]);
    const facts = reviewCommitFields((await readReview(dataRoot, edit.name))?.review, edit.purpose, editTrigger(edit).kind === "passive");
    const extra = [
      `依据: ${oneLine(facts.rationale)}`, `评估: ${oneLine(facts.evaluation)}`,
      ...(editTrigger(edit).kind === "passive" ? ["触发: Harness 工程师"] : []),
      ...(meta ? [`结果: ${meta.result}`] : []),
      ...(meta?.userReason ? [`用户理由: ${oneLine(meta.userReason)}`] : []),
      ...(meta?.because ? [`原因类型: ${meta.because}`] : []),
    ];
    await runGit(edit.worktree, ["commit", "--allow-empty", "--no-verify", "-F", "-"], { input: `放弃 ${edit.name}: ${oneLine(reason)}\n\n目的: ${oneLine(edit.purpose)}\n会话: ${edit.sessionId}\n${edit.agentId && !isBaseAgent(edit.agentId) ? `Agent: ${edit.agentId}\n` : ""}${extra.map((line) => `${line}\n`).join("")}` });
  }
  const commit = (await runGit(repo, ["rev-parse", edit.branch])).stdout.trim();
  const archiveRef = `refs/archive/${edit.name}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
  await runGit(repo, ["update-ref", archiveRef, commit]);
  await removeEditGit(repo, edit);
  await removeEdit(dataRoot, edit.name);
  return { archiveRef, commit };
}

export type HistoryCommit = { commit: string; date: string; title: string; fields?: CommitFields; kinds?: readonly EvolutionChangeKind[] };
/** 归档提交的正文里记下的几项（`discardEdit`）；老的归档只有 `purpose` 和 `session`。 */
export type ArchivedDetail = { purpose?: string; session?: string; agent?: string; rationale?: string; evaluation?: string; trigger?: CommitTrigger; result?: DiscardMeta["result"]; userReason?: string; because?: NonNullable<DiscardMeta["because"]> };
export type ArchivedEdit = { ref: string; name: string; commit: string; date: string; title: string; detail: ArchivedDetail; kinds?: readonly EvolutionChangeKind[] };
export type HarnessHistory = { commits: HistoryCommit[]; archived: ArchivedEdit[] };

/** Recent commits on `main` (fields parsed when the message has the fixed format) and archived edits, newest first. `"all"` reads everything. */
export async function history(dataRoot: string, limit: number | "all" = 20): Promise<HarnessHistory> {
  const { repo } = harnessPaths(dataRoot);
  const log = (await runGit(repo, ["log", MAIN_BRANCH, ...(limit === "all" ? [] : [`-n${limit}`]), "--format=%H%x1f%cI%x1f%B%x1e"])).stdout;
  const commits = log.split("\x1e").map((item) => item.trim()).filter(Boolean).map((item): HistoryCommit => {
    const [commit = "", date = "", message = ""] = item.split("\x1f");
    const fields = parseCommitMessage(message.trim());
    return { commit, date, title: message.split("\n")[0]!.trim(), ...(fields ? { fields } : {}) };
  });
  const refs = (await runGit(repo, ["for-each-ref", "--sort=-creatordate", ...(limit === "all" ? [] : [`--count=${limit}`]), "--format=%(refname)%1f%(objectname)%1f%(creatordate:iso-strict)%1f%(subject)%1f%(body)%1e", "refs/archive/"])).stdout;
  const archived = refs.split("\x1e").map((item) => item.trim()).filter(Boolean).map((line): ArchivedEdit => {
    const [ref = "", commit = "", date = "", title = "", body = ""] = line.split("\x1f");
    return { ref, name: ref.replace(/^refs\/archive\//, "").replace(/-\d{8}T\d{6}Z$/, ""), commit, date, title, detail: parseArchiveBody(body) };
  });
  // Explicit history query, never on a request/stream path. Read manifests only for the commits being listed.
  for (const item of [...commits, ...archived]) item.kinds = await historicalKinds(dataRoot, item.commit, "ref" in item);
  return { commits, archived };
}

export function parseArchiveBody(body: string): ArchivedDetail {
  const fields = new Map<string, string>();
  for (const line of body.split("\n")) {
    const match = /^(目的|会话|Agent|依据|评估|触发|结果|用户理由|原因类型): ?(.*)$/.exec(line);
    if (match) fields.set(match[1]!, match[2]!);
  }
  const trigger = fields.get("触发");
  const result = fields.get("结果");
  const because = fields.get("原因类型");
  return {
    ...(fields.has("依据") ? { rationale: fields.get("依据")! } : {}),
    ...(fields.has("评估") ? { evaluation: fields.get("评估")! } : {}),
    ...(fields.has("目的") ? { purpose: fields.get("目的")! } : {}),
    ...(fields.has("会话") ? { session: fields.get("会话")! } : {}),
    ...(fields.has("Agent") ? { agent: fields.get("Agent")! } : {}),
    ...(trigger === "用户要求" || trigger === "Harness 工程师" ? { trigger } : {}),
    ...(result === "已拒绝" || result === "已放弃" ? { result } : {}),
    ...(fields.has("用户理由") ? { userReason: fields.get("用户理由")! } : {}),
    ...(because === "evaluation-worse" || because === "expired" ? { because } : {}),
  };
}

export async function removeEditGit(repo: string, edit: Edit): Promise<void> {
  if (existsSync(edit.worktree)) await runGit(repo, ["worktree", "remove", "--force", "--force", edit.worktree]);
  await runGit(repo, ["worktree", "prune"]);
  await runGit(repo, ["branch", "-D", edit.branch], { okCodes: [1] });
}

function blocked(message: string, nextStep: string, repo: string): MergeResult {
  return { status: "blocked", failures: [{ stage: "sync", file: repo, message, nextStep }] };
}

async function historicalKinds(dataRoot: string, commit: string, archived: boolean): Promise<EvolutionChangeKind[]> {
  const { repo } = harnessPaths(dataRoot);
  const base = (await runGit(repo, archived ? ["merge-base", MAIN_BRANCH, commit] : ["rev-parse", "--verify", `${commit}^`], { okCodes: [1, 128] })).stdout.trim();
  if (!base) return [];
  const paths = (await runGit(repo, ["diff", "--no-renames", "--name-only", "-z", base, commit])).stdout.split("\0").filter(Boolean);
  if (!paths.some(path => /^bundles\/[^/]+\/(context|plugins)\//.test(path))) return [];
  const [before, after] = await Promise.all([readRepoAt(dataRoot, base), readRepoAt(dataRoot, commit)]);
  return before.ok && after.ok ? changeKinds(before.value, after.value, paths) : [];
}
