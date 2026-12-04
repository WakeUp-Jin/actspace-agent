import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import { agentProfileFile } from "./agent-layout.js";
import { EditInputError } from "./edits.js";
import { runGit } from "./git.js";
import { setProfileBundle } from "./profile.js";
import { INITIAL_PROFILE } from "./repo.js";
import { NAME_PATTERN } from "./validate.js";

/** `plugin_edit_start` `copy` entries that start with this copy a package of the pool instead of a built-in plugin. */
export const BUNDLE_COPY_PREFIX = "bundle:";

export function isBundleCopy(id: string): boolean {
  return id.startsWith(BUNDLE_COPY_PREFIX);
}

export type CopyBundleInput = {
  /** The edit's worktree. */
  worktree: string;
  /** The package to copy (`bundles/<from>/`), and the new name. */
  from: string;
  to: string;
  /** The Agent that moves to the copy: its `harness.yml` stops listing `from` and lists `to`. */
  agentId: string;
  /** The commit the old package goes back to (`main`). */
  base: string;
};

/**
 * Copies a whole package of the pool under a new name and switches one Agent to the copy: the shared-package rule's way out.
 *
 * - `bundles/<to>/` is the worktree's current `bundles/<from>/` (the edits already made go with it); plugin ids and the package name are renamed (`custom.<from>.` → `custom.<to>.`).
 * - `bundles/<from>/` goes back to its content at `base`, so the Agents still using it see no change.
 * - `agents/<agentId>/harness.yml` lists `<to>` in the place of `<from>`.
 */
export async function copyBundlePackage(input: CopyBundleInput): Promise<{ copied: string[] }> {
  const { worktree, from, to, agentId, base } = input;
  if (!NAME_PATTERN.test(to)) throw new EditInputError(`新插件包名 "${to}" 不合法：只能用小写字母、数字和连字符，例如 weather-tools。`);
  if (from === to) throw new EditInputError(`新插件包名要和原来的 ${from} 不同。`);
  const source = join(worktree, "bundles", from);
  const target = join(worktree, "bundles", to);
  if (!existsSync(source)) throw new EditInputError(`插件包 ${from} 不存在：用 harness_inspect 的 plugins 查看现有的插件包。`);
  if (existsSync(target)) throw new EditInputError(`插件包 ${to} 已经存在：换一个新名字。`);
  await cp(source, target, { recursive: true });
  await renamePackage(target, from, to);
  // The old package goes back to what everyone else uses; edits made to it live on in the copy.
  await runGit(worktree, ["rm", "-r", "-f", "--quiet", "--ignore-unmatch", "--", `bundles/${from}`]);
  await rm(source, { recursive: true, force: true });
  await runGit(worktree, ["checkout", base, "--", `bundles/${from}`], { okCodes: [1] });
  const profile = join(worktree, ...agentProfileFile(agentId).split("/"));
  const text = (await readTextIfExists(profile)) ?? INITIAL_PROFILE;
  const switched = setProfileBundle(setProfileBundle(text, from, false), to, true);
  await mkdir(dirname(profile), { recursive: true });
  await writeFile(profile, switched);
  return { copied: [`bundles/${to}/`, agentProfileFile(agentId)] };
}

/** Rewrites what carries the package's name: `package.json` `name` and every plugin manifest's `id` prefix. */
async function renamePackage(root: string, from: string, to: string): Promise<void> {
  const pkgFile = join(root, "package.json");
  const pkgText = await readTextIfExists(pkgFile);
  if (pkgText !== undefined) {
    const pkg = JSON.parse(pkgText) as Record<string, unknown>;
    await writeFile(pkgFile, `${JSON.stringify({ ...pkg, name: to }, null, 2)}\n`);
  }
  const plugins = join(root, "plugins");
  if (!existsSync(plugins)) return;
  for (const dir of await readdir(plugins, { withFileTypes: true })) {
    const manifestFile = join(plugins, dir.name, "manifest.json");
    const manifestText = dir.isDirectory() ? await readTextIfExists(manifestFile) : undefined;
    if (manifestText === undefined) continue;
    const manifest = JSON.parse(manifestText) as { id?: string };
    if (typeof manifest.id === "string" && manifest.id.startsWith(`custom.${from}.`)) manifest.id = `custom.${to}.${manifest.id.slice(`custom.${from}.`.length)}`;
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  // patch.yml names the plugins by folder, which did not change; parse it so a broken file fails here, not at submit.
  const patch = await readTextIfExists(join(root, "patch.yml"));
  if (patch !== undefined) parseDocument(patch);
}

/** Reads a text file, or `undefined` when it is not there (one call, so nothing changes between a check and the read). */
async function readTextIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
