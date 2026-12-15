import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { desktopPath, desktopWorkspaceDirectoryName, homePath } from "@actspace/shared";

export function desktopFallbackWorkspace(dataRoot: string, getDocuments: () => string): string {
  // A redirected or incomplete Windows profile can lack a Documents known
  // folder. This fallback is not required to open an existing Host workspace.
  try {
    const documents = getDocuments();
    if (isAbsolute(documents)) return join(documents, "ActSpace", "default-workspace");
  } catch { /* Use the same sibling directory as the desktop Host. */ }
  return join(dirname(dataRoot), desktopWorkspaceDirectoryName(basename(dataRoot)));
}

export type AppDataRoots = {
  /** 主目录（`~/.actspace`）：产品数据，Runtime 的 `dataRoot`。 */
  readonly dataRoot: string;
  /** 桌面端目录（Electron `userData`）：只属于这台电脑上桌面外壳的东西。 */
  readonly desktopRoot: string;
  readonly sessionRoot: string;
  readonly logRoot: string;
  readonly tmpRoot: string;
  readonly defaultWorkspaceRoot: string;
  readonly workspaceRoot: string;
};

type ReadText = (path: string) => Promise<string>;

export type ResolveAppDataRootsInput = {
  /** 主目录。 */
  dataRoot: string;
  /** 桌面端目录（Electron userData）。 */
  desktopRoot: string;
  defaultWorkspaceRoot: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  readText?: ReadText;
};

type ActspacePackageJson = {
  name?: string;
};

async function isActspaceRepoRoot(dir: string, readText: ReadText): Promise<boolean> {
  try {
    const raw = await readText(join(dir, "package.json"));
    const pkg = JSON.parse(raw) as ActspacePackageJson;
    return pkg.name === "actspace";
  } catch {
    return false;
  }
}

export async function resolveRepoRoot(input: ResolveAppDataRootsInput): Promise<string | null> {
  const readText = input.readText ?? ((path) => readFile(path, "utf-8"));
  const explicit = input.env.ACTSPACE_REPO_ROOT;
  if (explicit) {
    if (!(await isActspaceRepoRoot(explicit, readText))) {
      throw new Error(`ACTSPACE_REPO_ROOT is not an actspace repo: ${explicit}`);
    }
    return explicit;
  }

  let current = input.cwd;
  while (true) {
    if (await isActspaceRepoRoot(current, readText)) {
      return current;
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export async function resolveAppDataRoots(input: ResolveAppDataRootsInput): Promise<AppDataRoots> {
  const repoRoot = await resolveRepoRoot(input);
  const workspaceRoot = input.env.ACTSPACE_WORKSPACE_ROOT || repoRoot || input.defaultWorkspaceRoot;
  return {
    dataRoot: input.dataRoot,
    desktopRoot: input.desktopRoot,
    sessionRoot: homePath(input.dataRoot, "sessions"),
    // 从仓库启动的开发版写仓库的 logs/；安装版写桌面端目录的 logs/。
    logRoot: repoRoot ? join(repoRoot, "logs") : desktopPath(input.desktopRoot, "logs"),
    tmpRoot: homePath(input.dataRoot, "tmp"),
    defaultWorkspaceRoot: input.defaultWorkspaceRoot,
    workspaceRoot,
  };
}
