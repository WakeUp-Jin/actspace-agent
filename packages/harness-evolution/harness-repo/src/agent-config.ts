import { recordedMainHead, recordMainHead, verifyMain, withMainRepoWrite } from "./main-head.js";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homePath, type AgentRecord, type SpaceRecord } from "@actspace/shared";
import { parseContextTextFile } from "@actspace/context-texts";
import { agentDir, agentProfileFile, assertAgentId, isAgentId } from "./agent-layout.js";
import { runGit } from "./git.js";
import { ensureRepo, harnessPaths, headOf, INITIAL_PROFILE, MAIN_BRANCH } from "./repo.js";

export { withMainRepoWrite } from "./main-head.js";

const guidanceText = (text: string) => `---\nmode: append\n---\n${text}`;

/** Initial configuration is part of creating a Worker, before its first session can read main. */
export function createAgentConfig(dataRoot: string, agentId: string, guidance: string): Promise<void> {
  assertWorkerId(agentId);
  return withMainRepoWrite(dataRoot, async () => {
    const { repo } = await ensureRepo(dataRoot);
    await verifyMain(dataRoot, false);
    const dir = agentDir(agentId);
    if (await lstat(join(repo, dir)).catch(missing)) throw new Error(`Agent configuration already exists: ${dir}`);
    await mkdir(join(repo, dir, "context"), { recursive: true });
    const files = [agentProfileFile(agentId), `${dir}/context/system.md`];
    await writeFile(join(repo, files[0]!), INITIAL_PROFILE, { flag: "wx", mode: 0o600 });
    await writeFile(join(repo, files[1]!), guidanceText(guidance), { flag: "wx", mode: 0o600 });
    await commitPaths(dataRoot, repo, files, `新增 Agent 配置：${agentId}`);
  });
}

/** Read the committed instructions, never an unreviewed working copy. */
export async function readAgentGuidance(dataRoot: string, agentId: string): Promise<string | undefined> {
  assertWorkerId(agentId);
  const head = await recordedMainHead(dataRoot);
  if (!/^[a-f0-9]{40,64}$/.test(head)) return;
  const { stdout } = await runGit(harnessPaths(dataRoot).repo,
    ["cat-file", "blob", `${head}:${agentDir(agentId)}/context/system.md`], { okCodes: [128] });
  if (!stdout) return;
  const file = parseContextTextFile(stdout);
  if (file.mode === "append") return file.text;
}

/** Replace only a clean, tracked Worker guidance file. Undo refuses to overwrite a later edit. */
export function updateAgentGuidance(dataRoot: string, agentId: string, guidance: string) {
  assertWorkerId(agentId);
  const path = `${agentDir(agentId)}/context/system.md`;
  const replace = (next: string, expected?: string) => withMainRepoWrite(dataRoot, async () => {
    const { repo } = harnessPaths(dataRoot);
    await verifyMain(dataRoot, false);
    if (!await regularPath(repo, path) || (await runGit(repo, ["status", "--porcelain", "--", path])).stdout)
      throw new Error("工作指引不存在或有未提交的修改。");
    await runGit(repo, ["ls-files", "--error-unmatch", "--", path]);
    const file = join(repo, path);
    const prior = await readFile(file, "utf8");
    if (expected !== undefined && prior !== expected) throw new Error("工作指引已被其他操作修改。");
    if (prior !== next) {
      await writeFile(file, next);
      await commitPaths(dataRoot, repo, [path], `更新 Agent 工作指引：${agentId}`);
    }
    return prior;
  });
  const next = guidanceText(guidance);
  return replace(next).then(prior => async () => { await replace(prior, next); });
}

/** Deleting an identity also commits its configuration deletion; other paths and index entries stay intact. */
export function removeAgentConfig(dataRoot: string, agentId: string): Promise<void> {
  assertWorkerId(agentId);
  return withMainRepoWrite(dataRoot, async () => {
    const repo = harnessPaths(dataRoot).repo;
    const dir = agentDir(agentId);
    if (!(await lstat(join(repo, dir)).catch(missing)) && !(await headOf(repo))) return;
    await ensureRepo(dataRoot);
    await verifyMain(dataRoot, false);
    const tracked = (await runGit(repo, ["ls-files", "-z", "--", dir])).stdout.split("\0").filter(Boolean);
    await rm(join(repo, dir), { recursive: true, force: true });
    if (tracked.length > 0) await commitPaths(dataRoot, repo, tracked, `删除 Agent 配置：${agentId}`);
  });
}

/**
 * PR #137 wrote raw guidance outside git. Only adopt that exact untracked file for a persisted coordinator-created
 * Space member (including promoted members). Unknown Agents, profiles, other texts, tracked edits and symlinks are not ours.
 * Also finishes legacy deletions only when the identity and directory are gone and every tracked file is unstaged-deleted.
 * Called under the main write lock, before the unchanged dirty-check gate.
 * Work is proportional to changed Agent paths and (only for guidance candidates) Space records, never Session journals.
 */
export async function repairLegacyAgentGuidance(dataRoot: string): Promise<void> {
  const repo = harnessPaths(dataRoot).repo;
  const changes = (await runGit(repo, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", "agents"])).stdout.split("\0");
  await repairLegacyRemovedAgents(dataRoot, changes);
  const candidates = changes.flatMap(line => {
    const match = /^\?\? (agents\/(agt_[A-Za-z0-9_-]+)\/context\/system\.md)$/.exec(line);
    return match && isAgentId(match[2]!) ? [{ path: match[1]!, id: match[2]! }] : [];
  });
  if (candidates.length === 0) return;
  const spaces = await readdir(homePath(dataRoot, "spaces"), { withFileTypes: true }).catch(missing);
  const members = new Map<string, Set<string>>();
  for (const entry of spaces ?? []) {
    if (!entry.isDirectory() || !/^spc_[A-Za-z0-9_-]+$/.test(entry.name)) continue;
    const space = await readJson<SpaceRecord>(homePath(dataRoot, "spaces", entry.name, "space.json"));
    if (space?.schemaVersion !== 1 || space.id !== entry.name || !Array.isArray(space.members)) continue;
    members.set(space.id, new Set(space.members.filter(m => m?.addedBy === "coordinator").map(m => m.agentId)));
  }
  const files: string[] = [];
  for (const { path, id } of candidates) {
    const agent = await readJson<AgentRecord>(homePath(dataRoot, "agents", id, "agent.json"));
    if (agent?.schemaVersion !== 1 || agent.id !== id || agent.origin !== "coordinator") continue;
    const scope = agent.scope;
    const member = scope && typeof scope === "object" && "space" in scope
      ? members.get(scope.space)?.has(id)
      : scope === "global" && agent.promotedAt && [...members.values()].some(ids => ids.has(id));
    if (!member || !(await regularPath(repo, path))) continue;
    const text = await readFile(join(repo, path), "utf8");
    // Keep an already valid append header; older releases wrote the guidance verbatim without one.
    let valid = false;
    try { valid = parseContextTextFile(text).mode === "append"; } catch { /* raw guidance */ }
    if (!valid && text.startsWith("---\n")) continue;
    await verifyMain(dataRoot, false);
    if (!valid) await writeFile(join(repo, path), guidanceText(text), { mode: 0o600 });
    files.push(path);
  }
  if (files.length > 0) await commitPaths(dataRoot, repo, files, "修复：把 Space 创建的 Agent guidance 纳入版本管理");
}

/** The old roster removed configuration before identity; only this completed deletion shape can be inferred safely. */
async function repairLegacyRemovedAgents(dataRoot: string, changes: readonly string[]): Promise<void> {
  const repo = harnessPaths(dataRoot).repo;
  const agents = new Map<string, string[]>();
  for (const line of changes) {
    const match = /^.{2} agents\/(agt_[A-Za-z0-9_-]+)\//.exec(line);
    if (!match || !isAgentId(match[1]!)) continue;
    const id = match[1]!;
    const own = agents.get(id) ?? [];
    own.push(line);
    agents.set(id, own);
  }
  for (const [id, own] of agents) {
    if (!own.every(line => line.startsWith(" D "))) continue;
    const dir = agentDir(id);
    if (await lstat(join(repo, dir)).catch(missing)) continue;
    if (await lstat(homePath(dataRoot, "agents", id, "agent.json")).catch(missing)) continue;
    const tracked = (await runGit(repo, ["ls-tree", "-r", "--name-only", "-z", MAIN_BRANCH, "--", dir])).stdout.split("\0").filter(Boolean);
    const deleted = new Set(own.map(line => line.slice(3)));
    if (tracked.length === 0 || tracked.length !== deleted.size || !tracked.every(path => deleted.has(path))) continue;
    await verifyMain(dataRoot, false);
    await commitPaths(dataRoot, repo, tracked, `删除 Agent 配置：${id}`);
  }
}

async function commitPaths(dataRoot: string, repo: string, paths: readonly string[], message: string): Promise<void> {
  const before = await verifyMain(dataRoot, false);
  await runGit(repo, ["add", "-A", "--", ...paths]);
  // --only excludes other staged files and preserves their staged/unstaged split.
  await runGit(repo, ["commit", "--only", "-m", message, "--", ...paths]);
  const [commit, parent] = (await runGit(repo, ["rev-list", "-1", "--parents", "HEAD"])).stdout.trim().split(" ");
  if (!commit || parent !== before) throw new Error("写入 Agent 配置期间 main 已改变。");
  await recordMainHead(dataRoot, commit);
}

function assertWorkerId(id: string): void {
  assertAgentId(id);
  if (!isAgentId(id)) throw new Error("Agent lifecycle writes cannot change the base Harness.");
}

async function regularPath(repo: string, path: string): Promise<boolean> {
  const parts = path.split("/");
  for (let n = 1; n <= parts.length; n++) {
    const stat = await lstat(join(repo, ...parts.slice(0, n))).catch(missing);
    if (!stat || (n === parts.length ? !stat.isFile() : !stat.isDirectory())) return false;
  }
  return true;
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; }
  catch (error) { if (error instanceof SyntaxError) return undefined; return missing(error); }
}

function missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  return undefined;
}
