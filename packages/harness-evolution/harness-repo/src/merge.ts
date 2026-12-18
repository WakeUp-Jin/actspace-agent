import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { editTrigger, type EditFailure, type EditRecord } from "./contracts.js";
import { changeKinds } from "./context-review.js";
import { readRepoAt } from "./read.js";
import { reviewCommitFields } from "./review-fields.js";
import type { ContextTextGetter, EvolutionChangeKind } from "@actspace/shared";
import { editHead, removeEdit, readReview } from "./edits.js";
import { runGit } from "./git.js";
import { isMainHeadError, recordedMainHead, recordMainHead, verifyMain } from "./main-head.js";
import { isTrialError, trialMerge, type Trial } from "./trial.js";
import { harnessPaths, headOf, MAIN_BRANCH } from "./repo.js";
import { sharedPackageFailures } from "./shared-packages.js";
import { isBaseAgent } from "./agent-layout.js";
import { repairLegacyAgentGuidance, withMainRepoWrite } from "./agent-config.js";

type Edit = EditRecord;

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

export type MergeInput = Pick<CommitFields, "kind" | "bundle" | "summary" | "changes" | "verification" | "rationale" | "evaluation"> & { trigger?: CommitTrigger };

export type MergeResult =
  /** One new commit on `main`. A journaled caller owns cleanup. */
  | { status: "merged"; commit: string }
  /** The branch has nothing `main` does not already have. Nothing was removed. */
  | { status: "empty"; nextStep: string }
  /** `main` could not take the branch; `main` is unchanged and the edit is kept. */
  | { status: "blocked"; failures: EditFailure[] };

type MergeOptions = {
  getText?: ContextTextGetter;
  trial?: Trial;
  /** Save the intent before touching main. The caller then owns cleanup after durable approval. */
  journal?: (commit: string, trial: Trial) => Promise<void>;
};

/** Preserve the submitted history. The checked tree must still have the same two parents. */
export function mergeEdit(dataRoot: string, edit: Edit, input: MergeInput, options: MergeOptions = {}): Promise<MergeResult> {
  return withMainRepoWrite(dataRoot, () => mergeOnMain(dataRoot, edit, input, options));
}

async function mergeOnMain(dataRoot: string, edit: Edit, input: MergeInput, options: MergeOptions): Promise<MergeResult> {
  const { repo } = harnessPaths(dataRoot);
  let trial: Trial;
  try {
    if (!options.trial && !edit.submittedCommit) await repairLegacyAgentGuidance(dataRoot);
    const submitted = edit.submittedCommit ?? await headOf(repo, edit.branch);
    if (!submitted) return blocked("修改分支不存在：" + edit.branch, "", repo);
    trial = options.trial ?? await trialMerge(dataRoot, submitted);
    if (trial.main !== await verifyMain(dataRoot) || trial.submitted !== submitted || (edit.pendingMain && edit.pendingMain !== trial.main)) {
      return blocked("试合后 main 已改变。", "", repo);
    }
  } catch (error) {
    if (isMainHeadError(error) || isTrialError(error)) return blocked(error.message, "", repo);
    throw error;
  }
  if (trial.tree === (await runGit(repo, ["rev-parse", trial.main + "^{tree}"])).stdout.trim()) return { status: "empty", nextStep: "这次修改和 main 一样。" };
  // The shared-package rule again, now that the lock is held and `main` cannot move: another Agent may have started using a package since the submit check.
  if (!isBaseAgent(edit.agentId)) {
    const shared = await sharedPackageFailures({ dataRoot, branch: trial.tree, agentId: edit.agentId, ...(options.getText ? { getText: options.getText } : {}) });
    if (shared.length > 0) return { status: "blocked", failures: shared.map((failure) => ({ ...failure, stage: "sync" as const })) };
  }
  // 触发默认跟着修改记录走：被动修改记成 Harness 工程师，其余是用户要求。
  const trigger = input.trigger ?? (editTrigger(edit).kind === "passive" ? "Harness 工程师" : "用户要求");
  const saved = await readReview(dataRoot, edit.name);
  const facts = reviewCommitFields(saved?.review, edit.purpose, editTrigger(edit).kind === "passive");
  const message = formatCommitMessage({ ...input, ...facts, trigger, purpose: edit.purpose, session: edit.sessionId, ...(edit.agentId && !isBaseAgent(edit.agentId) ? { agent: edit.agentId } : {}) });
  const commit = (await runGit(repo, ["commit-tree", trial.tree, "-p", trial.main, "-p", trial.submitted, "-F", "-"], { input: message })).stdout.trim();
  await options.journal?.(commit, trial);
  // Check out the exact checked tree. update-ref refuses a concurrent move of main.
  await runGit(repo, ["read-tree", "-u", "-m", trial.main, commit]);
  try {
    await runGit(repo, ["update-ref", "refs/heads/main", commit, trial.main]);
  } catch (error) {
    await runGit(repo, ["read-tree", "-u", "-m", commit, trial.main]);
    return blocked(String(error), "", repo);
  }
  await recordMainHead(dataRoot, commit);
  if (!options.journal) {
    await snapshotAfterSubmit(dataRoot, { ...edit, submittedCommit: trial.submitted }, commit);
    await cleanupEdit(dataRoot, edit);
  }
  return { status: "merged", commit };
}

/** Resume only the exact commit recorded before checkout, never a newly computed merge. */
export async function resumeMerge(dataRoot: string, before: string, commit: string): Promise<void> {
  const { repo } = harnessPaths(dataRoot);
  const current = await headOf(repo);
  if (current === before) {
    await verifyMain(dataRoot, false);
    const tree = (await runGit(repo, ["write-tree"])).stdout.trim();
    const target = (await runGit(repo, ["rev-parse", commit + "^{tree}"])).stdout.trim();
    if (tree === target) {
      await runGit(repo, ["diff", "--quiet"]);
    } else {
      await verifyMain(dataRoot);
      await runGit(repo, ["read-tree", "-u", "-m", before, commit]);
    }
    await runGit(repo, ["update-ref", "refs/heads/main", commit, before]);
    await recordMainHead(dataRoot, commit);
  } else if (current === commit && await recordedMainHead(dataRoot) === before) {
    await recordMainHead(dataRoot, commit);
  }
  const head = await verifyMain(dataRoot);
  if (head !== commit) await runGit(repo, ["merge-base", "--is-ancestor", commit, head]);
}

export type DiscardResult = { archiveRef: string; commit: string };

/** 归档提交里额外记下的几项，历史页（`evolutionHistory`）靠它们区分「已拒绝」「已放弃」和原因。 */
export type DiscardMeta = {
  result: "已拒绝" | "已放弃";
  /** 用户拒绝时填的理由。 */
  userReason?: string;
};

/**
 * Keeps what the worktree held as `refs/archive/<name>-<UTC time>` (design V1-02 §2), then removes the
 * worktree, the branch and the record. Conflict markers and the unmerged index versions remain recoverable.
 * 被动修改的归档多记触发和 `meta`（V2-03 §3.6）。
 */
export async function discardEdit(dataRoot: string, edit: Edit, reason: string, meta?: DiscardMeta): Promise<DiscardResult> {
  const { repo } = harnessPaths(dataRoot);
  const facts = reviewCommitFields((await readReview(dataRoot, edit.name))?.review, edit.purpose, editTrigger(edit).kind === "passive");
  const result = meta?.result ?? "已放弃";
  const message = [
    result + " " + edit.name + ": " + oneLine(reason), "",
    "目的: " + oneLine(edit.purpose), "会话: " + oneLine(edit.sessionId),
    ...(edit.agentId && !isBaseAgent(edit.agentId) ? ["Agent: " + edit.agentId] : []),
    "依据: " + oneLine(facts.rationale), "评估: " + oneLine(facts.evaluation),
    ...(editTrigger(edit).kind === "passive" ? ["触发: Harness 工程师"] : []),
    "结果: " + result,
    ...(meta?.userReason ? ["用户理由: " + oneLine(meta.userReason)] : []),
    ...(result === "已放弃" ? ["放弃原因: " + oneLine(reason)] : []),
  ].join("\n");
  const commit = (await snapshot(dataRoot, edit, message, true))!;
  const archiveRef = `refs/archive/${edit.name}-${new Date().toISOString().replace(/[-:]/g, "")}`;
  await runGit(repo, ["update-ref", archiveRef, commit, ""]);
  await cleanupEdit(dataRoot, edit);
  return { archiveRef, commit };
}

/** Keep the branch tip as first parent. A distinct staged version is reachable via the second parent. */
async function snapshot(dataRoot: string, edit: Edit, message: string, archive: boolean, previous?: string): Promise<string | undefined> {
  const { repo } = harnessPaths(dataRoot);
  const parent = await headOf(repo, edit.branch) ?? edit.submittedCommit ?? await headOf(repo);
  if (!parent) throw new Error("快照没有可用提交。");
  const base = (await runGit(repo, ["rev-parse", parent + "^{tree}"])).stdout.trim();
  let tree = base;
  const staged = new Set<string>();
  if (existsSync(join(edit.worktree, ".git"))) {
    await editHead(dataRoot, edit, false);
    const dir = await mkdtemp(join(tmpdir(), "actspace-snapshot-"));
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    const git = async (args: string[], input?: string) => (await runGit(edit.worktree, args, { env, input })).stdout.trim();
    try {
      const unmerged = (await runGit(edit.worktree, ["ls-files", "--unmerged", "-z"])).stdout;
      if (unmerged) {
        // An unresolved index has no single tree. Keep base, ours and theirs alongside any cleanly staged files.
        const entries = (await runGit(edit.worktree, ["ls-files", "--stage", "-z"])).stdout.split("\0").filter(Boolean);
        for (const stage of ["1", "2", "3"]) {
          const files = entries.filter(line => ["0", stage].includes(line.split("\t", 1)[0]!.slice(-1)));
          await git(["read-tree", "--empty"]);
          await git(["update-index", "-z", "--index-info"], files.map(line => line.replace(/^([0-7]+ [a-f0-9]+) [0-3]\t/, "$1\t") + "\0").join(""));
          staged.add(await git(["write-tree"]));
        }
      } else {
        const index = (await runGit(edit.worktree, ["write-tree"])).stdout.trim();
        staged.add(index);
        await git(["read-tree", index]);
      }
      await git(["add", "-A"]);
      tree = await git(["write-tree"]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  staged.delete(base);
  staged.delete(tree);
  if (!archive && parent === edit.submittedCommit && !staged.size && tree === base) return undefined;
  if (previous) {
    const [savedTree, tip, ...indexes] = (await runGit(repo, ["show", "-s", "--format=%T %P", previous])).stdout.trim().split(" ");
    if (savedTree === tree && tip === parent && indexes.length === staged.size) {
      const versions = await Promise.all(indexes.map(async id => (await runGit(repo, ["rev-parse", id + "^{tree}"])).stdout.trim()));
      if (versions.every(version => staged.has(version))) return undefined;
    }
  }
  const parents = ["-p", parent];
  for (const version of staged) {
    const index = await runGit(repo, ["commit-tree", version, "-p", parent, "-m", "暂存区 " + edit.name]);
    parents.push("-p", index.stdout.trim());
  }
  return (await runGit(repo, ["commit-tree", tree, ...parents, "-F", "-"], { input: message })).stdout.trim();
}

/** Separate from refs/archive: successful edits must not be listed again as discarded. */
export async function snapshotAfterSubmit(dataRoot: string, edit: Edit, merged: string): Promise<string[]> {
  const { repo } = harnessPaths(dataRoot);
  const prefix = `refs/snapshots/${edit.name}-${merged}`;
  const refs = (await runGit(repo, ["for-each-ref", "--sort=version:refname", "--format=%(refname)", prefix, prefix + "-*"])).stdout.trim().split("\n").filter(Boolean);
  const commit = await snapshot(dataRoot, edit, "上线时的分支和草稿 " + edit.name + "\n申请提交: " + edit.submittedCommit, false, refs.at(-1));
  if (commit) {
    const ref = refs.length ? prefix + "-" + (refs.length + 1) : prefix;
    await runGit(repo, ["update-ref", ref, commit, ""]);
    refs.push(ref);
  }
  return refs;
}

export async function cleanupEdit(dataRoot: string, edit: Edit): Promise<void> {
  await removeEditGit(harnessPaths(dataRoot).repo, edit);
  await removeEdit(dataRoot, edit.name);
}

export type HistoryCommit = { ref: string; commit: string; date: string; title: string; fields?: CommitFields; kinds?: readonly EvolutionChangeKind[] };
/** 归档提交的正文里记下的几项（`discardEdit`）；老的归档只有 `purpose` 和 `session`。 */
export type ArchivedDetail = { purpose?: string; session?: string; agent?: string; rationale?: string; evaluation?: string; trigger?: CommitTrigger; result?: DiscardMeta["result"]; userReason?: string; abandonedReason?: string };
export type ArchivedEdit = { ref: string; name: string; commit: string; date: string; title: string; detail: ArchivedDetail; kinds?: readonly EvolutionChangeKind[] };
export type HarnessHistory = { commits: HistoryCommit[]; archived: ArchivedEdit[] };

/** Recent commits on `main` (fields parsed when the message has the fixed format) and archived edits, newest first. `"all"` reads everything. */
export async function history(dataRoot: string, limit: number | "all" = 20): Promise<HarnessHistory> {
  const { repo } = harnessPaths(dataRoot);
  // Before the first edit there is no history. An empty directory must not pick up a parent repository.
  if (!existsSync(join(repo, ".git"))) return { commits: [], archived: [] };
  const log = (await runGit(repo, ["log", "--first-parent", MAIN_BRANCH, ...(limit === "all" ? [] : [`-n${limit}`]), "--format=%H%x1f%cI%x1f%B%x1e"])).stdout;
  const commits = log.split("\x1e").map((item) => item.trim()).filter(Boolean).map((item): HistoryCommit => {
    const [commit = "", date = "", message = ""] = item.split("\x1f");
    const fields = parseCommitMessage(message.trim());
    return { ref: commit, commit, date, title: message.split("\n")[0]!.trim(), ...(fields ? { fields } : {}) };
  });
  const refs = (await runGit(repo, ["for-each-ref", "--sort=-creatordate", ...(limit === "all" ? [] : [`--count=${limit}`]), "--format=%(refname)%1f%(objectname)%1f%(creatordate:iso-strict)%1f%(subject)%1f%(body)%1e", "refs/archive/"])).stdout;
  const archived = refs.split("\x1e").map((item) => item.trim()).filter(Boolean).map((line): ArchivedEdit => {
    const [ref = "", commit = "", date = "", title = "", body = ""] = line.split("\x1f");
    return { ref, name: ref.replace(/^refs\/archive\//, "").replace(/-\d{8}T\d{6}(?:\.\d{3})?Z$/, ""), commit, date, title, detail: parseArchiveBody(body) };
  });
  // Explicit history query, never on a request/stream path. Read manifests only for the commits being listed.
  for (const item of [...commits, ...archived]) item.kinds = await historicalKinds(dataRoot, item.commit, "detail" in item);
  return { commits, archived };
}

export function parseArchiveBody(body: string): ArchivedDetail {
  const fields = new Map<string, string>();
  for (const line of body.split("\n")) {
    const match = /^(目的|会话|Agent|依据|评估|触发|结果|用户理由|放弃原因): ?(.*)$/.exec(line);
    if (match) fields.set(match[1]!, match[2]!);
  }
  const trigger = fields.get("触发");
  const result = fields.get("结果");
  return {
    ...(fields.has("依据") ? { rationale: fields.get("依据")! } : {}),
    ...(fields.has("评估") ? { evaluation: fields.get("评估")! } : {}),
    ...(fields.has("目的") ? { purpose: fields.get("目的")! } : {}),
    ...(fields.has("会话") ? { session: fields.get("会话")! } : {}),
    ...(fields.has("Agent") ? { agent: fields.get("Agent")! } : {}),
    ...(trigger === "用户要求" || trigger === "Harness 工程师" ? { trigger } : {}),
    ...(result === "已拒绝" || result === "已放弃" ? { result } : {}),
    ...(fields.has("用户理由") ? { userReason: fields.get("用户理由")! } : {}),
    ...(fields.has("放弃原因") ? { abandonedReason: fields.get("放弃原因")! } : {}),
  };
}

export async function removeEditGit(repo: string, edit: Edit): Promise<void> {
  if (existsSync(join(edit.worktree, ".git"))) await runGit(repo, ["worktree", "remove", "--force", "--force", edit.worktree]);
  if (await headOf(repo, edit.branch)) await runGit(repo, ["branch", "-D", edit.branch]);
}

function blocked(message: string, nextStep: string, repo: string): MergeResult {
  return { status: "blocked", failures: [{ stage: "sync", file: repo, message, nextStep }] };
}

async function historicalKinds(dataRoot: string, commit: string, archived: boolean): Promise<EvolutionChangeKind[]> {
  const { repo } = harnessPaths(dataRoot);
  const base = (await runGit(repo, archived ? ["merge-base", MAIN_BRANCH, commit] : ["rev-parse", "--verify", `${commit}^`], { okCodes: [1, 128] })).stdout.trim();
  if (!base) return [];
  const paths = (await runGit(repo, ["diff", "--no-renames", "--name-only", "-z", base, commit])).stdout.split("\0").filter(Boolean);
  if (!paths.some(path => /^(?:bundles\/[^/]+\/(?:context|plugins)|agents\/[^/]+\/context)\//.test(path))) return [];
  const [before, after] = await Promise.all([readRepoAt(dataRoot, base), readRepoAt(dataRoot, commit)]);
  return before.ok && after.ok ? changeKinds(before.value, after.value, paths) : [];
}
