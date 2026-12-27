import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv[2] === "--check";
const source = resolve(process.argv[3] ?? join(repoRoot, "artifacts/agent-cli-managed"));
// `--linux-portable` 给两种架构写的是同一个文件（包里没有本机二进制），安装包只放一份，评估插件让两种架构都用它。
// 两份来源都要在而且内容相同，这样放进去的一定是可移植包，不会是给某一种架构单独打的包。
const digests = [];
for (const arch of ["arm64", "x64"]) {
  const bytes = await readFile(join(source, `linux-${arch}/actspace-agent.tar.gz`)).catch(error => {
    throw new Error(`缺少 Linux ${arch} 评估命令行包；请在 Linux 或 macOS 运行 pnpm package:agent-cli --linux-portable，或设置 ACTSPACE_EVALUATION_CLI_ROOT`, { cause: error });
  });
  if (bytes.length === 0) throw new Error(`Linux ${arch} 评估命令行包为空：${source}`);
  digests.push(createHash("sha256").update(bytes).digest("hex"));
}
if (digests[0] !== digests[1]) throw new Error("Linux arm64 和 x64 的评估命令行包内容不一样，安装包里只能放一份两种架构共用的包；请在 Linux 或 macOS 重新运行 pnpm package:agent-cli --linux-portable");
const archive = join(source, "linux-x64/actspace-agent.tar.gz");
if (checkOnly) {
  // 两份字节相同，只需检查一次压缩包和入口文件。
  // Git Bash 的 tar 会把绝对路径中的 Windows 盘符当作远程主机。
  execFileSync("tar", ["-tzf", basename(archive), "actspace-agent/bin/actspace-agent", "actspace-agent/dist/cli.js"], {
    cwd: dirname(archive), stdio: ["ignore", "ignore", "inherit"],
  });
  process.exit(0);
}
const deploy = resolve(process.argv[2]);
const target = join(deploy, "evaluation/agent-cli-managed");
await mkdir(target, { recursive: true });
await copyFile(archive, join(target, "actspace-agent.tar.gz"));
await copyFile(join(repoRoot, "packages/harness-evolution/harness-evaluation/actspace_agent.py"), join(deploy, "evaluation/actspace_agent.py"));
