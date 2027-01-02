// 只读 gh api。历史记录只作定位线索，不影响 GitHub 检查结果。
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify, stripVTControlCharacters } from "node:util";
import { GATE_JOB, UNASSIGNED } from "./ci-rerun-unassigned.mjs";

const cli = promisify(execFile);
async function api(path) {
  const { stdout } = await cli("gh", ["api", "repos/{owner}/{repo}/" + path], { maxBuffer: 24 * 1024 * 1024, timeout: 30000 });
  return path.endsWith("/logs") ? stdout : JSON.parse(stdout);
}

export function argumentsFor(args) {
  const { values } = parseArgs({ args, options: {
    pr: { type: "string" }, run: { type: "string" }, history: { type: "string", default: "5" }, watch: { type: "boolean" },
  } });
  const id = Number(values.pr ?? values.run);
  if ((values.pr === undefined) === (values.run === undefined) || !Number.isSafeInteger(id) || id <= 0 || !/^(?:[0-9]|1[0-9]|20)$/.test(values.history)) {
    throw new Error("用法：pnpm ci:diagnose --pr <编号> 或 --run <编号> [--history 0..20] [--watch]");
  }
  return { [values.pr ? "pr" : "run"]: id, history: Number(values.history), watch: values.watch };
}

const clean = line => stripVTControlCharacters(line).replace(/^\d{4}-\d\d-\d\dT\S+Z\s*/, "").replace(/[\x00-\x1f\x7f]/g, " ").trim();
const fileOf = path => path?.replaceAll("\\", "/").replace(/^.*?\/actspace-agent\/actspace-agent\//, "").replace(/^.*?\/(scripts\/test\/)/, "$1");
export function extract(log) {
  const lines = log.split("\n").map(clean);
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const vitest = line.match(/^(?:(\S+) test: )?FAIL\s+(?:\S+\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+>\s+(.+)/);
    const tap = line.match(/^not ok \d+ - (.+)/);
    const assertion = line.match(/^AssertionError \[ERR_ASSERTION\]: ([^:]+):/);
    const ts = line.match(/(?:##\[error\])?([.\w/-]+\.tsx?)\(\d+,\d+\): error (TS\d+)/);
    const visual = line.match(/^FAIL (\S+)：\d+ 个像素/);
    if (!vitest && !tap && !assertion && !ts && !visual) continue;
    const near = lines.slice(i + 1, i + 12);
    const file = vitest ? [vitest[1], vitest[2]].filter(Boolean).join("/") : tap ? near.join("\n").match(/location: ['"](.+?\.mjs):/)?.[1] : ts?.[1];
    const title = vitest?.[3] ?? tap?.[1] ?? assertion?.[1] ?? ts?.[2] ?? visual[1];
    const reason = near.findIndex(l => /(?:Error|error):/.test(l));
    const message = reason === -1 ? line : /^error: \|-?$/.test(near[reason]) ? near[reason + 1] : near[reason];
    items.push({ file: fileOf(file), title, message: (message || line).slice(0, 260) });
  }
  return items;
}

const group = name => name.replace(/ \(\d+\/\d+\)$/, "");
const same = (a, b) => a.title && a.title === b.title && a.file === b.file && group(a.job) === group(b.job);
export function classify(item, past, files, recovered = false) {
  if (item.unassigned) return "未分配 runner";
  if (recovered && item.title) return "同次运行重跑后通过，疑似不稳定";
  if (past.some(old => old.main && same(item, old))) return "主线有相同失败记录";
  if (item.file && files.some(f => f === item.file || f.endsWith("/" + item.file))) return "当前改动涉及失败文件";
  return "证据不足";
}

export const failedJobs = jobs => jobs.filter(j => j.name !== GATE_JOB && ["failure", "timed_out", "cancelled", "startup_failure"].includes(j.conclusion));
const jobsAt = (run, attempt) => "actions/runs/" + run.id + (attempt ? "/attempts/" + attempt : "") + "/jobs?per_page=100";

async function inspect(job, request) {
  const info = { job: job.name, url: job.html_url, step: job.steps?.find(s => s.conclusion === "failure")?.name };
  if (job.conclusion === "cancelled" && !job.runner_id && !job.runner_name && !job.steps?.length) {
    const annotations = await request("check-runs/" + job.id + "/annotations").catch(() => []);
    return [{ ...info, unassigned: annotations.some(a => UNASSIGNED.test(a.message)), message: "取消，未执行步骤" }];
  }
  try {
    const log = await request("actions/jobs/" + job.id + "/logs");
    const entries = extract(log);
    if (entries.length) return entries.map(item => ({ ...info, ...item }));
    const error = log.split("\n").map(clean).find(l => /^(##\[error\]|Error:|✖ )/.test(l));
    return [{ ...info, message: error?.slice(0, 220) || job.conclusion }];
  } catch { return [{ ...info, message: "日志不可用，请查看作业链接" }]; }
}

const layout = {
  "Member settings layout": "member-settings-layout", "Space panel tab layout": "space-panel-tab-layout",
  "Conversation scroll": "conversation-scroll", "File grant scope layout": "file-grant-scope-layout",
  "Control bounds": "control-bounds", "Composer palette layout": "composer-palette-layout",
  "Visual regression": "visual", "Accessibility (axe)": "a11y",
};
function reproduce(item) {
  if (Object.hasOwn(layout, item.step)) return "pnpm --filter @actspace/desktop test:" + layout[item.step];
  const file = item.job.startsWith("桌面端测试") && item.file?.startsWith("src/") ? "apps/desktop/" + item.file : item.file;
  if (file === "scripts/test/platform.test.mjs") return "ACTSPACE_TEST_DESKTOP=1 node --test scripts/test/platform.test.mjs (Unix)";
  if (/^(apps|packages|scripts)\/[\w./-]+\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && !file.includes("..")) return "pnpm test " + file;
  return item.step === "Typecheck" ? "pnpm typecheck" : undefined;
}

async function selectRun(opts, request) {
  if (opts.run) {
    const run = await request("actions/runs/" + opts.run);
    if (run.path !== ".github/workflows/ci.yml") throw new Error("仅支持 ci.yml 的运行");
    return run;
  }
  const { head } = await request("pulls/" + opts.pr);
  const { workflow_runs: runs } = await request("actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head.sha);
  const run = runs.find(r => r.head_branch === head.ref && r.head_repository?.full_name === head.repo?.full_name &&
    (!r.pull_requests?.length || r.pull_requests.some(pr => pr.number === opts.pr)));
  if (!run) throw new Error("未找到这个 PR 当前提交的 CI，请指定 --run");
  return run;
}

async function history(run, items, count, request, log) {
  if (!count || !items.some(i => i.title)) return [];
  const before = encodeURIComponent("<" + run.created_at);
  const list = await request("actions/workflows/ci.yml/runs?status=failure&created=" + before + "&per_page=" + count);
  const past = [];
  for (const old of list.workflow_runs) {
    if (old.created_at >= run.created_at) continue;
    try {
      const { jobs } = await request(jobsAt(old));
      for (const job of failedJobs(jobs)) {
        if (!items.some(item => item.title && group(item.job) === group(job.name))) continue;
        const found = await inspect(job, request);
        if (found.some(x => x.message === "日志不可用，请查看作业链接")) log("历史日志不可用 " + old.id);
        for (const row of found) past.push({ ...row, id: old.id, main: old.event === "push" && old.head_branch === "main" });
      }
    } catch { log("历史运行读取失败 " + old.id); }
  }
  return past;
}

async function changedFiles(pr, request) {
  const files = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await request("pulls/" + pr + "/files?per_page=100&page=" + page);
    files.push(...batch.map(f => f.filename));
    if (batch.length < 100) break;
  }
  return files;
}

export async function diagnose(opts, request = api, log = console.log) {
  const run = await selectRun(opts, request);
  log(["CI", run.id, run.head_sha, run.html_url].join(" "));
  let jobs;
  for (;;) {
    ({ jobs } = await request(jobsAt(run)));
    if (!opts.watch || failedJobs(jobs).length || run.status === "completed") break;
    log("等待首个失败或本次运行结束");
    await delay(15000);
    Object.assign(run, await request("actions/runs/" + run.id));
  }
  const broken = failedJobs(jobs);
  const recovered = [];
  if (run.run_attempt > 1) {
    const previous = (await request(jobsAt(run, run.run_attempt - 1))).jobs;
    for (const old of failedJobs(previous)) {
      if (jobs.some(j => j.name === old.name && j.conclusion === "success")) recovered.push(old);
    }
  }
  const items = [];
  for (const job of [...broken, ...recovered]) {
    log([job.name, job.conclusion, job.html_url].join(" "));
    for (const item of await inspect(job, request)) {
      items.push({ ...item, recovered: recovered.includes(job) });
      log([item.step, item.title, item.message].filter(Boolean).join(" · "));
      const command = reproduce(item);
      if (command) log("复现参考 " + command);
    }
  }
  if (items.length) {
    const files = opts.pr && items.some(item => item.file)
      ? await changedFiles(opts.pr, request).catch(() => { log("无法核对 PR 文件"); return []; }) : [];
    const past = await history(run, items, opts.history, request, log).catch(() => { log("无法核对历史运行"); return []; });
    for (const item of items) {
      const hits = [...new Set(past.filter(old => same(item, old)).map(old => old.id))];
      log([item.title ?? item.job, classify(item, past, files, item.recovered), hits.length ? "历史运行 " + hits.join(", ") : ""].filter(Boolean).join(" · "));
    }
  }
  log("当前结论 " + (run.conclusion ?? run.status));
  if (run.conclusion === "cancelled") return 2;
  if (broken.length || run.conclusion === "failure") return 1;
  return run.conclusion === "success" ? 0 : 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await diagnose(argumentsFor(process.argv.slice(2))); }
  catch (error) { console.error(clean(error.message)); process.exitCode = 2; }
}
