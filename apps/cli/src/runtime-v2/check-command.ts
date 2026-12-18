import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ServiceSettings } from "@actspace/agent-host";
import { harnessPaths, isBaseAgent, listEdits, MAIN_BRANCH, runGit } from "@actspace/harness-repo";
import { checkPluginEdit } from "@actspace/plugin-manager";
import type { AgentRuntimeService, BootedRuntimeProfile } from "@actspace/runtime";
import type { ContextTextsService } from "@actspace/shared";
import { bootCli } from "./host-adapter";
import { loadRuntimeModule, type RuntimeModule } from "./loader";
import { profileService } from "./profile-service";

async function locate(directory: string) {
  const worktree = await realpath(directory);
  const dataRoot = resolve(worktree, "../../..");
  const { repo, worktrees } = harnessPaths(dataRoot);
  if (dirname(worktree) !== worktrees) throw new Error("目录不在 harness/worktrees 下。");
  const [top, common, branch] = (await runGit(worktree, [
    "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD",
  ])).stdout.trimEnd().split(/\r?\n/);
  // Git for Windows 输出正斜杠，realpath 和 join 使用系统分隔符。
  if (!branch || normalize(top) !== worktree || normalize(common) !== join(repo, ".git")) throw new Error("worktree 不属于旁边的 harness/repo。");
  const record = (await listEdits(dataRoot)).find(edit => edit.name === basename(worktree));
  if (!record || await realpath(record.worktree) !== worktree) throw new Error("没有登记这个 worktree。");
  const agentId = isBaseAgent(record.agentId) ? undefined : record.agentId;
  // git status 默认会刷新索引。
  const dirty = !!(await runGit(worktree, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"])).stdout;
  return { dataRoot, worktree, branch, agentId, dirty };
}

// Host 的文本表合并了 main 注册的默认文本。沙箱可能让临时选择存储打不开，
// 此时 Host 仍能启动，但需要直接挂载内置 main，不经过持久化选择。
async function openMain(runtime: RuntimeModule, profile: BootedRuntimeProfile, agent: AgentRuntimeService) {
  try {
    if (agent.harnesses.running("main")) return await agent.harnesses.acquire("main");
    return await runtime.mountHarness(profile.context, await agent.harnessInputs!.builtin("main"));
  } catch (error) {
    throw new Error("检查环境无法挂载 main：" + (error instanceof Error ? error.message : String(error)), { cause: error });
  }
}

async function ensureTexts(runtime: RuntimeModule, main: Awaited<ReturnType<typeof openMain>>, texts: ContextTextsService, workspace: string) {
  const tools = runtime.getLeasedService(main, runtime.TOOL_RUNTIME_SERVICE);
  const prompt = runtime.getLeasedService(main, runtime.PROMPT_RUNTIME_SERVICE);
  const registered = runtime.getLeasedService(main, runtime.CONTEXT_TEXTS_SERVICE);
  if (!tools || !prompt || !registered) throw new Error("检查环境的 main 缺少工具、提示词或文本服务。");
  // 启动时的全局文本登记是异步的。只解析全局来源，等到登记完成再做预览。
  const source = await prompt.resolveForTurn(workspace, "check", true);
  const definitions = tools.registry.listRegisteredDefinitions();
  if (!definitions.length) throw new Error("检查环境的 main 没有注册任何工具。");
  const expected = [
    "system/core/identity",
    ...registered.list().map(entry => entry.id),
    ...definitions.map(tool => `tool/${tool.name}/description`),
    ...(source.globalInstructions ?? []).map(rule => `system/${rule.id}`),
    ...source.skills.list().map(skill => `skills/${skill.id}`),
  ];
  const missing = expected.find(id => !texts.entry(id));
  if (missing) throw new Error(`检查环境的文本登记表不完整，缺少 ${missing}。`);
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

  // 只读原目录的规则和 Skill。启动、设置、工作目录和内置产物全部隔离。
  const source = await runtime.prepareUserPromptSource(dataRoot);
  const skills = await source.loadGlobalSkills?.() ?? source.skills;
  const userPromptSource = { ...source, skills, skillsLoaded: true, loadGlobalSkills: undefined };
  const root = await mkdtemp(join(tmpdir(), "actspace-check-"));
  try {
    const settings = await ServiceSettings.readOnly(root);
    try {
      const { profile } = await bootCli({
        kind: "cli-run", settings, dataRoot: root, workspace: root, userPromptSource,
        permissionMode: "default", mock: true, persistentArtifacts: false,
      });
      try {
        const agent = profileService(profile, "agent.runtime");
        const inputs = agent?.harnessInputs;
        const texts = profileService(profile, "context.texts");
        if (!agent || !inputs || !texts) throw new Error("检查所需的 Harness 或文本登记表没有启动。");
        const main = await openMain(runtime, profile, agent);
        try {
          await ensureTexts(runtime, main, texts, root);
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
        } finally {
          if ("release" in main) await main.release();
          else await main.dispose();
        }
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
