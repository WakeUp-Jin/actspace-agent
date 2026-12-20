// 用法：node scripts/run-with-clean-tmp.mjs <命令> [参数…]
//
// 给命令一个空的临时目录再跑它。命令成功后这个目录里不该剩东西，剩了就失败并按前缀列出来。
// CI 的测试步骤都经过这里：测试建的临时目录要在用例结束时自己删掉，
// 否则每跑一次全量测试，开发机的临时目录里就多出几百个目录。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 最多列出这么多种前缀，再多的只报总数。 */
const LISTED = 20;

/** Node 的编译缓存目录。pnpm 和 vite 的命令行入口会打开编译缓存，Node 默认把它建在临时目录下。 */
const TOOL_ENTRIES = new Set(["node-compile-cache"]);

/** 工具自己放在临时目录里的东西，和测试写得对不对无关：上面点名的，和以点开头的（比如 git 给提交签名时写的密钥文件）。 */
function ownedByTool(name) {
  return name.startsWith(".") || TOOL_ENTRIES.has(name);
}

/**
 * 目录里剩下的条目，按前缀分组、多的在前。`mkdtemp` 在名字末尾加 6 个随机字符，去掉它再分组：
 * `doc-ws-a1B2c3` 和 `doc-ws-x9Y8z7` 算同一种。工具自己放的不算。
 */
export function leftovers(dir) {
  const groups = new Map();
  for (const name of readdirSync(dir)) {
    if (ownedByTool(name)) continue;
    const prefix = name.replace(/[A-Za-z0-9]{6}$/, "*");
    groups.set(prefix, (groups.get(prefix) ?? 0) + 1);
  }
  return [...groups].map(([prefix, count]) => ({ prefix, count })).sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix));
}

/** 失败时打印的内容，一行一种前缀。 */
export function describeLeftovers(groups) {
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const lines = groups.slice(0, LISTED).map(({ prefix, count }) => `  ${String(count).padStart(4)}  ${prefix}`);
  if (groups.length > LISTED) lines.push(`  ……另有 ${groups.length - LISTED} 种前缀`);
  return [
    `测试跑完后，临时目录里还剩 ${total} 个没删的条目：`,
    ...lines,
    "测试建的临时目录要在用例结束时删掉（afterEach、onTestFinished 或 finally）。",
    `在仓库里搜前缀能找到是哪个测试建的，例如 rg '${groups[0].prefix.replace(/\*$/, "")}'。`,
  ].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    console.error("用法：node scripts/run-with-clean-tmp.mjs <命令> [参数…]");
    process.exit(2);
  }
  // 名字要短：测试会在临时目录下面建 Unix 套接字，套接字路径的总长有上限（Linux 108 字节，macOS 104 字节）。
  const dir = mkdtempSync(join(tmpdir(), "t-"));
  let status = 1;
  try {
    // Windows 上 pnpm 是 .cmd，要经 shell 才能启动。
    const result = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir } });
    if (result.error) console.error(`启动 ${command} 失败：${result.error.message}`);
    status = result.status ?? 1;
    // 命令失败时不检查：失败的用例常常来不及清理，这时再列一遍只会盖住真正的失败。
    if (status === 0) {
      const groups = leftovers(dir);
      if (groups.length > 0) {
        console.error(describeLeftovers(groups));
        status = 1;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  process.exit(status);
}
