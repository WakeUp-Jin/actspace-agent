// `pnpm test:scripts` 的测试部分：一次 `node --test` 跑完 scripts/test/ 下的测试文件，文件之间并行。
// 逐个 `test:*` 脚本串行跑时，两个各带 31 s 固定等待的进程级测试排着队，整条链要 80 s 以上；
// 并行后总时长约等于那一段等待。新增的 scripts/test/*.test.mjs 自动包含在内，不用再登记到 package.json。
// 命令行上写了文件就只跑这些（`pnpm test scripts/test/x.test.mjs` 和 `pnpm test:changed` 这样用）。
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 由 `pnpm test:agent-cli:process` 在 Agent CLI 工作流里按 CLI 支持的最低 Node 版本单独跑。 */
export const EXCLUDED = new Set(["agent-cli-process.test.mjs", "agent-cli-safety.test.mjs"]);
/** harness-recovery 和 host-receipt 各有一段写死的 31 s 等待；host-roundtrip（17 个 Host 插件的往返）和 plugin-edit（自写插件的端到端）每例启动一次 Host 进程，最慢。排在最前，其余文件在剩下的槽里跑完。 */
const SLOW_FIRST = ["host-roundtrip-process.test.mjs", "plugin-edit-process.test.mjs", "harness-recovery-process.test.mjs", "host-receipt-process.test.mjs"];

/** 默认会跑的脚本测试文件，相对仓库根。 */
export function scriptTestFiles(root = repoRoot) {
  return readdirSync(join(root, "scripts", "test"))
    .filter((name) => name.endsWith(".test.mjs") && !EXCLUDED.has(name))
    .sort()
    .map((name) => `scripts/test/${name}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const named = process.argv.slice(2);
  const files = named.length > 0 ? named : scriptTestFiles();
  const slow = (file) => SLOW_FIRST.includes(basename(file));
  const ordered = [...files.filter(slow), ...files.filter((file) => !slow(file))];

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
