// GitHub 有时分不出 runner：作业排队十几分钟后被取消，「CI 汇总」跟着失败，代码其实一步都没跑。
// CI 每跑完一次，.github/workflows/ci-rerun.yml 调这个脚本：失败只有这一个原因时重跑失败的作业，次数有上限（MAX_RERUNS）。
// 规则和边界见 docs/CICD.md 的「没分到 runner 时自动重跑」。
//
// 本地只判断、不重跑：
//   GITHUB_TOKEN="$(gh auth token)" GITHUB_REPOSITORY=<owner>/<repo> RUN_ID=<运行编号> DRY_RUN=true node scripts/ci-rerun-unassigned.mjs
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** ci.yml 里汇总其他作业结果的那个作业。别的作业没分到 runner 时它一定跟着失败，不算另一处失败。 */
export const GATE_JOB = "CI 汇总";

/** GitHub 挂在没分到 runner 的作业上的注解。排队时被新的推送顶掉的作业其余都一样，只有这句不同。 */
export const UNASSIGNED = /was not acquired by Runner/i;

/**
 * 同一次运行最多重跑几次，人手动点的重跑也算在里面：第 1 次到第 MAX_RERUNS 次运行失败后各重跑一次，再失败就不管了。
 * ci-rerun.yml 的 if 里写着同一个数，第 MAX_RERUNS + 1 次以后的运行不起 runner。
 */
export const MAX_RERUNS = 3;

const no = (reason) => ({ rerun: false, reason });
const failed = (job) => !["success", "skipped", "neutral"].includes(job.conclusion);
const neverStarted = (job) =>
  job.conclusion === "cancelled" && !job.runner_id && !job.runner_name && (job.steps ?? []).length === 0;
const names = (jobs) => jobs.map((job) => `「${job.name}」`).join("、");

/**
 * 这次运行要不要重跑。source 的每个方法读一样东西，用到才读：前面已经定下不重跑，后面的就不读了。
 * 「还是不是最新的」放在最后查，离发起重跑最近：重跑会进原来的并发组，组里有更新的运行在跑就会把它取消。
 */
export async function decide(source) {
  const run = await source.run();
  if (run.run_attempt > MAX_RERUNS) return no(`已经重跑过 ${run.run_attempt - 1} 次，上限是 ${MAX_RERUNS} 次`);
  if (run.status !== "completed") return no(`运行还没结束（${run.status}）`);
  if (run.conclusion !== "failure") return no(`运行的结论是 ${run.conclusion}，不是 failure`);

  const broken = (await source.jobs(run)).filter((job) => failed(job) && job.name !== GATE_JOB);
  const waiting = broken.filter(neverStarted);
  const others = broken.filter((job) => !neverStarted(job));
  if (others.length > 0) return no(`有作业失败的原因不是没分到 runner：${names(others)}`);
  if (waiting.length === 0) return no(`除「${GATE_JOB}」外没有失败的作业`);
  for (const job of waiting) {
    const messages = (await source.annotations(job)).map((annotation) => annotation.message ?? "");
    if (!messages.some((message) => UNASSIGNED.test(message))) {
      return no(
        `${names([job])}一步都没跑就被取消，但注解里没有「not acquired by Runner」：${messages.join(" / ") || "没有注解"}`,
      );
    }
  }

  const branch = run.head_branch;
  const repo = run.head_repository?.full_name;
  if (!branch || !repo) return no("看不出这次运行来自哪个仓库的哪个分支");
  const newer = (await source.scopeRuns(run)).find(
    (other) =>
      other.run_number > run.run_number &&
      other.event === run.event &&
      other.head_branch === branch &&
      other.head_repository?.full_name === repo,
  );
  if (newer) return no(`${branch} 上已经有更新的一次运行（第 ${newer.run_number} 号）`);
  if (run.event === "pull_request") {
    const current = (await source.pulls(run)).some(
      (pull) => pull.head?.ref === branch && pull.head?.repo?.full_name === repo && pull.head?.sha === run.head_sha,
    );
    if (!current) return no(`没有打开的 PR 停在这次提交上：PR 已经合并或关闭，或者 ${branch} 有了新的提交`);
  }
  return { rerun: true, reason: `第 ${run.run_attempt} 次运行里没分到 runner 的作业：${names(waiting)}` };
}

/** 从 GitHub 的接口读。每页 100 条，一页满了才翻下一页。 */
export function githubSource({ api, repo, runId, token }) {
  const call = async (method, path) => {
    const fail = (what) => new Error(`${method} ${path} ${what}`);
    const response = await fetch(`${api}/repos/${repo}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "actspace-ci-rerun",
      },
      signal: AbortSignal.timeout(30_000),
    }).catch((error) => {
      throw fail(`没有得到回应：${error.cause?.message ?? error.message}`);
    });
    const body = await response.text();
    if (!response.ok) throw fail(`返回 ${response.status}：${body.slice(0, 300)}`);
    return body ? JSON.parse(body) : null;
  };
  const pages = async (path, pick) => {
    const all = [];
    for (let page = 1; ; page += 1) {
      const items = pick(await call("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`));
      all.push(...items);
      if (items.length < 100) return all;
    }
  };
  return {
    run: () => call("GET", `/actions/runs/${runId}`),
    // 点名刚读到的那一次：不点名时返回的是最新一次的作业，两次读取之间有人点了重跑的话，就不是失败的那一次了。
    jobs: (run) => pages(`/actions/runs/${runId}/attempts/${run.run_attempt}/jobs`, (body) => body.jobs),
    annotations: (job) => pages(`/check-runs/${job.id}/annotations`, (body) => body),
    // 按建立时间从新到旧排，更新的运行都在第一页。
    scopeRuns: async (run) => {
      const query = new URLSearchParams({ event: run.event, branch: run.head_branch, per_page: "100" });
      return (await call("GET", `/actions/workflows/${run.workflow_id}/runs?${query}`)).workflow_runs;
    },
    pulls: async (run) => {
      const query = new URLSearchParams({
        state: "open",
        head: `${run.head_repository.owner.login}:${run.head_branch}`,
        per_page: "100",
      });
      return call("GET", `/pulls?${query}`);
    },
    rerunFailedJobs: () => call("POST", `/actions/runs/${runId}/rerun-failed-jobs`),
  };
}

/** 作业名、分支名和注解来自被判断的那次运行，PR 写得了它们：去掉控制字符，换行后面的内容就不会被 Actions 当成命令。 */
const plain = (text) => text.replace(/\p{Cc}+/gu, " ");

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY: repo = "", RUN_ID: runId = "", GITHUB_TOKEN: token = "" } = process.env;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9]+$/.test(runId) || !token) {
    console.error("需要环境变量 GITHUB_REPOSITORY（owner/repo）、RUN_ID（运行编号，纯数字）和 GITHUB_TOKEN。");
    process.exit(2);
  }
  const dryRun = process.env.DRY_RUN === "true";
  let verdict;
  try {
    const source = githubSource({ api: process.env.GITHUB_API_URL || "https://api.github.com", repo, runId, token });
    const { rerun, reason } = await decide(source);
    if (rerun && !dryRun) await source.rerunFailedJobs();
    const done = !rerun ? "不重跑" : dryRun ? "会重跑失败的作业（这次只判断，没有重跑）" : "已重跑失败的作业";
    verdict = `${done}。${reason}。`;
  } catch (error) {
    // 哪一次请求没成写在消息里：读的没成就是没判断完，重跑的没成就是没重跑。
    console.error(plain(`CI 运行 ${runId}：出错。${error instanceof Error ? error.message : String(error)}`));
    process.exit(1);
  }
  const line = plain(`CI 运行 ${runId}：${verdict}`);
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}
