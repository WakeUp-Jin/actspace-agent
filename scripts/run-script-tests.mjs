// pnpm test:scripts 默认并行运行 scripts/test/ 的所有脚本测试，新增文件自动纳入。
// CI 用 --shard=1/2 和 --shard=2/2 分片。pnpm test 和 test:changed 也可以点名文件。
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 由 `pnpm test:agent-cli:process` 在 Agent CLI 工作流里按 CLI 支持的最低 Node 版本单独跑。 */
export const EXCLUDED = new Set(["agent-cli-process.test.mjs", "agent-cli-safety.test.mjs"]);
// 两个最重的 Host 套件放在不同片。前四个还包括各有一段固定等待的恢复与回执测试。
const SLOW_FIRST = [
  "host-roundtrip-process.test.mjs", "plugin-edit-process.test.mjs",
  "harness-recovery-process.test.mjs", "host-receipt-process.test.mjs",
  "host-prompt-cache-prefix-process.test.mjs", "desktop-forwarding.test.mjs",
];

/** 默认会跑的脚本测试文件，相对仓库根。 */
export function scriptTestFiles(root = repoRoot) {
  return readdirSync(join(root, "scripts", "test"))
    .filter((name) => name.endsWith(".test.mjs") && !EXCLUDED.has(name))
    .sort()
    .map((name) => `scripts/test/${name}`);
}

/** 默认跑全部。CI 先把重套件交错分配，剩下的按文件名轮流分配。 */
export function selectFiles(args, files = scriptTestFiles()) {
  const shard = args.length === 1 && /^--shard=([12])\/2$/.exec(args[0]);
  if (!shard && args.some(arg => arg.startsWith("-"))) throw new Error("用法：--shard=1/2 或 --shard=2/2，不能同时点名文件");
  const selected = !shard && args.length ? args : files;
  const priority = file => SLOW_FIRST.indexOf(basename(file));
  const slow = selected.filter(file => priority(file) >= 0).sort((a, b) => priority(a) - priority(b));
  const ordered = [...slow, ...selected.filter(file => priority(file) < 0)];
  if (!shard) return ordered;
  const part = ordered.filter((_, i) => i % 2 === Number(shard[1]) - 1);
  if (!part.length) throw new Error("脚本测试分片为空");
  return part;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ordered = selectFiles(process.argv.slice(2));

  // Windows 上每个进程级用例还会启动 Host、Git 或 PowerShell。避免多个套件同时冷启动挤占各自的时限。
  const limit = Number(process.env.ACTSPACE_SCRIPT_TEST_CONCURRENCY);
  const defaultConcurrency = process.platform === "win32" ? 1 : Math.max(4, availableParallelism() - 1);
  const concurrency = Number.isSafeInteger(limit) && limit > 0 ? limit : defaultConcurrency;
  // `pnpm test` 设 ACTSPACE_TEST_QUIET：只写失败的用例和一行汇总。CI 直接跑 test:scripts，保留完整 TAP。
  const reporter = process.env.ACTSPACE_TEST_QUIET === "1"
    ? ["--test-reporter=./scripts/quiet-test-reporter.mjs", "--test-reporter-destination=stdout"]
    : [];
  const result = spawnSync(process.execPath, ["--test", `--test-concurrency=${concurrency}`, ...reporter, ...ordered], { cwd: repoRoot, stdio: "inherit" });
  process.exit(result.status ?? 1);
}
