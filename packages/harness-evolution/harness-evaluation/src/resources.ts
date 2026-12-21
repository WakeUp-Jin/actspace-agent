import { access, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvaluationAbortSignal } from "@actspace/shared";
import { runCommand } from "./process.js";

export type EvaluationResources = { archiveRoot: string; adapter: string; packageScript?: string };
const exists = (path: string) => access(path).then(() => true, () => false);
/** 发布版资源在应用根目录，开发版从仓库 artifacts 取；不依赖当前工作目录。 */
export async function evaluationResources(): Promise<EvaluationResources> {
  const adapter = fileURLToPath(new URL("../actspace_agent.py", import.meta.url));
  let root = dirname(adapter);
  while (true) {
    const packaged = join(root, "evaluation/agent-cli-managed");
    if (await exists(packaged)) return { archiveRoot: packaged, adapter };
    const archiveRoot = join(root, "artifacts/agent-cli-managed");
    const packageScript = join(root, "scripts/package-agent-cli.mjs");
    if (process.platform === "linux" && root === join(dirname(adapter), "../../..") && await exists(packageScript))
      return { archiveRoot, adapter, packageScript };
    if (await exists(archiveRoot)) return { archiveRoot, adapter };
    const parent = dirname(root); if (parent === root) throw new Error("找不到 Linux 命令行包；请先准备 artifacts/agent-cli-managed/linux-{arm64,x64}");
    root = parent;
  }
}

const archiveReady = (file: string) => stat(file).then(info => info.isFile() && info.size > 0, () => false);

type ContainerArch = "arm64" | "x64";
/**
 * 发布版只带一份不含本机二进制的包，直接放在 archiveRoot 下，两种架构共用；开发版的包按架构分目录。
 * 共用的那一份优先：把新版本解压到旧版本的目录上时，旧版本按架构分目录的包还留在原处。
 */
async function archiveFor(archiveRoot: string, arch: ContainerArch) {
  for (const file of [join(archiveRoot, "actspace-agent.tar.gz"), join(archiveRoot, `linux-${arch}`, "actspace-agent.tar.gz")])
    if (await archiveReady(file)) return file;
  return undefined;
}

/** 容器架构到命令行包路径，交给适配器按容器的架构取；没有包的架构不在里面。 */
export type EvaluationArchives = Partial<Record<ContainerArch, string>>;
export async function evaluationArchives({ archiveRoot }: EvaluationResources): Promise<EvaluationArchives> {
  const archives: EvaluationArchives = {};
  for (const arch of ["arm64", "x64"] as const) {
    const file = await archiveFor(archiveRoot, arch);
    if (file) archives[arch] = file;
  }
  return archives;
}

/** 现有打包脚本仅支持在 Linux 上生成可移植包。临时生成，避免覆盖本机和 arm64 的产物。 */
export async function ensureCloudArchive(resources: EvaluationResources, env: NodeJS.ProcessEnv, signal?: EvaluationAbortSignal) {
  const { archiveRoot, packageScript } = resources;
  const archive = join(archiveRoot, "linux-x64", "actspace-agent.tar.gz");
  if (await archiveFor(archiveRoot, "x64")) return true;
  if (!packageScript || signal?.aborted) return false;
  await mkdir(archiveRoot, { recursive: true });
  const staging = await mkdtemp(join(archiveRoot, ".evaluation-"));
  try {
    const output = join(staging, "linux-x64");
    const result = await runCommand(process.execPath, [packageScript, "--linux-portable", "--out-dir", output], { env, signal });
    const generated = join(output, "actspace-agent.tar.gz");
    if (result.code !== 0 || !await archiveReady(generated)) return false;
    await mkdir(dirname(archive), { recursive: true });
    await rename(generated, archive);
    return true;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
