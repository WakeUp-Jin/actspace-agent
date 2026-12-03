import type { EditFailure } from "./contracts.js";
import { agentOfPath, agentProfileFile, BASE_AGENT_ID, isBaseAgent } from "./agent-layout.js";
import { runGit } from "./git.js";
import { gitSource } from "./read.js";
import { harnessPaths, MAIN_BRANCH } from "./repo.js";
import { parseProfile } from "./validate.js";

/** Who enables each package of the pool at `ref`: package name → Agent ids (`main` for the base's root `harness.yml`). */
export async function packageUsers(dataRoot: string, ref: string): Promise<Map<string, string[]>> {
  const source = gitSource(harnessPaths(dataRoot).repo, ref);
  const files = await source.list();
  const profiles = [...new Set(files.filter(path => path.endsWith("/harness.yml") && agentOfPath(path) !== undefined).map(path => agentOfPath(path)!)), BASE_AGENT_ID];
  const users = new Map<string, string[]>();
  for (const agent of profiles) {
    const file = agent === BASE_AGENT_ID ? "harness.yml" : agentProfileFile(agent);
    if (!files.includes(file)) continue;
    const parsed = parseProfile(await source.read(file), file);
    // A profile that does not parse enables nothing the Host could load; it cannot be a reason to refuse another Agent's edit.
    if (!parsed.ok) continue;
    for (const name of parsed.value.bundles) users.set(name, [...(users.get(name) ?? []), agent]);
  }
  return users;
}

/**
 * The shared-package rule (V1-02 §3): an Agent's edit may not change a package of the pool that another Agent also enables.
 * Changing it would change that Agent's next turn too. The failure says how to get a private copy.
 *
 * `existing` is judged against `main`: a package the edit adds is its own. `changedPaths` are the real repository paths the
 * edit changes against `main`. A package the Agent itself no longer enables after the edit is still checked (it was edited).
 */
export async function sharedPackageFailures(input: { dataRoot: string; branch: string; agentId: string | undefined; edit?: string }): Promise<EditFailure[]> {
  if (isBaseAgent(input.agentId)) return [];
  const { repo } = harnessPaths(input.dataRoot);
  const changed = (await runGit(repo, ["diff", "--no-renames", "--name-only", "-z", MAIN_BRANCH, input.branch])).stdout.split("\0").filter(Boolean);
  const touched = [...new Set(changed.flatMap(path => /^bundles\/([^/]+)\//.exec(path)?.[1] ?? []))].sort();
  if (touched.length === 0) return [];
  const users = await packageUsers(input.dataRoot, MAIN_BRANCH);
  const failures: EditFailure[] = [];
  for (const name of touched) {
    const others = (users.get(name) ?? []).filter(agent => agent !== input.agentId);
    if (others.length === 0) continue;
    const exists = (await runGit(repo, ["ls-tree", "--name-only", MAIN_BRANCH, `bundles/${name}`])).stdout.trim() !== "";
    if (!exists) continue;
    failures.push({
      stage: "check", file: `bundles/${name}/`,
      message: `插件包 ${name} 还被别的 Agent 启用（${others.map(agent => agent === BASE_AGENT_ID ? "底座" : agent).join("、")}），这次修改改了它，别的 Agent 的下一轮也会跟着变。`,
      judgement: "一个 Agent 的修改只能影响它自己。插件包是公共的，改它之前要先复制成这个 Agent 自己的一份。",
      nextStep: `把这次的修改放进一个新包：用 plugin_edit_start 在同一个修改名上再调用一次，copy 写 ["bundle:${name}"]，bundle 写新包名（例如 ${name}-mine）。Host 会把 ${name} 现在的内容连同你已经做的改动复制成新包，把 ${name} 还原成别人在用的样子，并把你的 harness.yml 从 ${name} 换成新包。然后再提交。`,
    });
  }
  return failures;
}
