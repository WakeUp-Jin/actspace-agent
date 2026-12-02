import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploy = resolve(process.argv[2]);
const source = resolve(process.argv[3] ?? join(repoRoot, "artifacts/agent-cli-managed"));
for (const arch of ["arm64", "x64"]) {
  const target = join(deploy, "evaluation/agent-cli-managed", `linux-${arch}`);
  await mkdir(target, { recursive: true });
  await copyFile(join(source, `linux-${arch}/actspace-agent.tar.gz`), join(target, "actspace-agent.tar.gz")).catch(error => {
    throw new Error(`缺少 Linux ${arch} 评估命令行包；请在 Linux 运行 pnpm package:agent-cli --linux-portable，或设置 ACTSPACE_EVALUATION_CLI_ROOT`, { cause: error });
  });
}
await copyFile(join(repoRoot, "packages/harness-evolution/harness-evaluation/actspace_agent.py"), join(deploy, "evaluation/actspace_agent.py"));
