import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type EvaluationResources = { archiveRoot: string; adapter: string };
/** 发布版资源在应用根目录，开发版从仓库 artifacts 取；不依赖当前工作目录。 */
export async function evaluationResources(): Promise<EvaluationResources> {
  const adapter = fileURLToPath(new URL("../actspace_agent.py", import.meta.url));
  let root = dirname(adapter);
  while (true) {
    for (const relative of ["evaluation/agent-cli-managed", "artifacts/agent-cli-managed"]) {
      const archiveRoot = join(root, relative);
      if (await access(archiveRoot).then(() => true, () => false)) return { archiveRoot, adapter };
    }
    const parent = dirname(root); if (parent === root) throw new Error("找不到 Linux 命令行包；请先准备 artifacts/agent-cli-managed/linux-{arm64,x64}");
    root = parent;
  }
}
