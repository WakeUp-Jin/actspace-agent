import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ServiceSettings } from "@actspace/agent-host";
import { harnessPaths, isBaseAgent, listEdits, MAIN_BRANCH, runGit } from "@actspace/harness-repo";
import { checkPluginEdit } from "@actspace/plugin-manager";
import { bootCli } from "./host-adapter";
import { loadRuntimeModule } from "./loader";
import { profileService } from "./profile-service";

async function locate(directory: string) {
  const worktree = await realpath(directory);
  const dataRoot = resolve(worktree, "../../..");
  const { repo, worktrees } = harnessPaths(dataRoot);
  if (dirname(worktree) !== worktrees) throw new Error("目录不在 harness/worktrees 下。");
  const [top, common, branch] = (await runGit(worktree, [
    "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD",
  ])).stdout.trimEnd().split("\n");
  if (top !== worktree || common !== join(repo, ".git") || !branch) throw new Error("worktree 不属于旁边的 harness/repo。");
  const record = (await listEdits(dataRoot)).find(edit => edit.name === basename(worktree));
  if (!record || await realpath(record.worktree) !== worktree) throw new Error("没有登记这个 worktree。");
  const agentId = isBaseAgent(record.agentId) ? undefined : record.agentId;
  // git status 默认会刷新索引。
  const dirty = !!(await runGit(worktree, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"])).stdout;
  return { dataRoot, worktree, branch, agentId, dirty };
}

async function check(target: Awaited<ReturnType<typeof locate>>) {
  const { dataRoot, worktree, branch, agentId } = target;
  const runtime = await loadRuntimeModule();
  const approved = await runtime.readApprovedState(dataRoot, agentId);
  const { repo } = harnessPaths(dataRoot);
  const approvedCommit = approved.approved?.commit ||
    (await runGit(repo, ["rev-list", "--max-parents=0", MAIN_BRANCH])).stdout.trim().split("\n").at(-1) || MAIN_BRANCH;
  // 未试合的分支只检查自己改过的包，包的使用者仍从最新 main 读取。
  const sharedDiffBase = agentId === undefined ? undefined :
    (await runGit(repo, ["merge-base", MAIN_BRANCH, branch])).stdout.trim();

  // builtin 会发布内置产物。只读启动、工作目录和设置都使用临时根。
  const root = await mkdtemp(join(tmpdir(), "actspace-check-"));
  try {
    const settings = await ServiceSettings.readOnly(root);
    try {
      const { profile } = await bootCli({
        kind: "cli-run", settings, dataRoot: root, workspace: root,
        permissionMode: "default", mock: true, persistentArtifacts: false,
      });
      try {
        const inputs = profileService(profile, "agent.runtime")?.harnessInputs;
        const texts = profileService(profile, "context.texts");
        if (!inputs || !texts) throw new Error("检查所需的 Harness 或文本登记表没有启动。");
        return await checkPluginEdit({
          dataRoot, worktree, branch, agentId, approvedCommit, sharedDiffBase,
          sharedModules: inputs.sharedModules, compatibility: inputs.compatibility,
          typesRoot: join(dirname(runtime.runtimeCordisConfigPath()), "dist", "plugin-types"),
          builtinEntries: runtime.builtinEntriesOf(),
          contextTexts: () => texts,
          base: async id => {
            const builtin = await inputs.builtin(id);
            return { composition: builtin.composition, artifacts: [...builtin.artifacts.values()] };
          },
        });
      } finally { await profile.shutdown(); }
    } finally { await settings.dispose(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}

export async function runCheckCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { worktree: { type: "string", multiple: true }, json: { type: "boolean" } } });
  if (values.worktree?.length !== 1 || !values.worktree[0]) throw new Error("用法：check --worktree <目录> [--json]");
  const target = await locate(values.worktree[0]);
  if (target.dirty) process.stderr.write("有未提交的改动，配置和文本只按已提交的内容检查\n");
  const result = await check(target);
  const failures = result.ok ? [] : result.failures.map(({ check, file, line, column, message }) =>
    ({ check, file, line, column, message }));
  if (values.json) {
    process.stdout.write(JSON.stringify({ ok: result.ok, dirty: target.dirty, failures }) + "\n");
  } else if (result.ok) {
    process.stdout.write("检查通过。\n");
  } else {
    for (const failure of failures) {
      const location = [failure.file, failure.line, failure.column].filter(value => value !== undefined).join(":");
      process.stdout.write([failure.check, location, failure.message].filter(Boolean).join(" ") + "\n");
    }
  }
  return result.ok ? 0 : 1;
}
