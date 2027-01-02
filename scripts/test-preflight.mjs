// 本机预检只追加检查，已有 test:changed 的选包、警告和退出码由 run-tests 负责。
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { main as runTests } from "./run-tests.mjs";
import { changedFiles, defaultBase } from "./test-scope.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const desktop = "pnpm --filter @actspace/desktop ";
const changed = "pnpm test:changed";
const docs = /^(docs\/|\.agents\/.*\.md$|\.github\/(ISSUE_TEMPLATE\/|PULL_REQUEST_TEMPLATE\.md$)|(?:apps\/site\/)?[^/]+\.md$)|\/README\.md$/;
const inputs = /^docs\/(roadmap\.md|releases\/feature-release-notes\.md|design-docs\/agent-plugin-runtime\/agent-contract-matrix\.generated\.md)$/;

export function preflightPlan(files, platform = process.platform, arch = process.arch) {
  const has = re => files.some(file => re.test(file));
  const commands = files.length ? ["npm run ci"] : [];
  const pending = [];
  if (files.every(file => docs.test(file) && !inputs.test(file))) return { commands, pending };
  const main = has(/^(apps\/desktop\/(src\/(main|preload)\/|package\.json)|packages\/(client\/client|external-engine\/engine-driver)\/|scripts\/(startup-budget\.json|check-startup-budget\.mjs))/);
  commands.push("pnpm check:desktop-build-graph", "pnpm run gen:contract-matrix --check", "pnpm build:deps", desktop + (main ? "build:app" : "build:electron"), changed);
  if (main) {
    commands.push("node scripts/check-desktop-runtime.mjs", "pnpm check:startup-budget --desktop-main");
    if (platform !== "linux") pending.push("Linux 主进程启动预算比对（本机只测量）");
  }
  if (has(/^apps\/site\/|^docs\/(roadmap\.md|releases\/feature-release-notes\.md)$/)) commands.push("pnpm build:site");
  if (has(/^apps\/desktop\/(src\/renderer\/|scripts\/|package\.json|.*\.css$)|^scripts\/a11y-baseline\.json/)) {
    const all = has(/\.css$|^apps\/desktop\/(scripts\/|package\.json|src\/renderer\/(styles|ui)\/)/);
    const space = has(/\/(space|right-panel)\/|RightPanel|WindowChromeBar|SplitView/);
    if (all || space) commands.push(desktop + "test:space-panel-tab-layout", desktop + "test:member-settings-layout");
    if (all || has(/\/(conversation|messages|turn-tail|composer|space|markdown)\//)) commands.push(desktop + "test:conversation-scroll");
    if (all || has(/composer|palette/i)) commands.push(desktop + "test:composer-palette-layout");
    if (all || has(/grant|approval|permission/i)) commands.push(desktop + "test:file-grant-scope-layout");
    commands.push(desktop + "test:control-bounds", desktop + "test:a11y");
    if (platform === "linux" && arch === "x64") commands.push(desktop + "test:visual");
    else pending.push("Linux x64 截图比对");
  }
  pending.push("完整 CI 分片、Linux / macOS / Windows 原生回归与打包");
  return { commands, pending };
}

export async function execute({ commands }, run) {
  let failed = false;
  for (const command of commands) {
    const status = await run(command);
    if (status !== 0) {
      failed = true;
      if (command === "pnpm build:deps" || command === "pnpm check:desktop-build-graph" || command.startsWith(desktop + "build:")) break;
    }
  }
  return Number(failed);
}

async function main() {
  const { values } = parseArgs({ options: { base: { type: "string" }, list: { type: "boolean" } } });
  const base = values.base ?? defaultBase(root);
  const { files, mergeBase } = changedFiles(root, base);
  const plan = preflightPlan(files);
  console.log("对比", mergeBase.slice(0, 8), "改动文件数", files.length);
  for (const note of plan.pending) console.log("待 CI 验证", note);
  return execute(plan, async command => {
    console.log(values.list ? "计划" : "运行", command);
    if (command === changed) return runTests(["--changed", "--base", base, ...(values.list ? ["--list"] : [])]);
    if (values.list) return 0;
    // 交给 shell 的只有上述固定命令。分支名、路径不拼进命令。
    const result = spawnSync(command, { cwd: root, shell: true, stdio: "inherit" });
    if (result.error || result.signal) throw result.error ?? new Error(result.signal);
    if (result.status !== 0) console.error("失败", command);
    return result.status;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 2; });
}
