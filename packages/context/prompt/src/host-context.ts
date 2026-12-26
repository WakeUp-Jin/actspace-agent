import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { homePath } from "@actspace/shared";
import { SkillCatalog, discoverSkills } from "@actspace/skill";

export type RuntimeInstructionSource = {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly content: string;
  readonly contentDigest: string;
  readonly exists?: boolean;
};

export type RuntimePromptSource = {
  readonly instructions: readonly RuntimeInstructionSource[];
  readonly globalInstructions?: readonly RuntimeInstructionSource[];
  readonly skillsLoaded?: boolean;
  readonly globalSkills?: SkillCatalog;
  /** Startup discovery excludes all workspace roots and is deferred until after mount. */
  readonly loadGlobalSkills?: () => Promise<SkillCatalog>;
  readonly skills: SkillCatalog;
  /** Problems that make the rules unusable (a file exists but cannot be read). The per-Turn loader fails the Turn on them. */
  readonly warnings: readonly string[];
  /** Non-fatal remarks (a chain hit its size budget). The rules that fit are still used. */
  readonly notices?: readonly string[];
};

export type PrepareRuntimePromptSourceOptions = {
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly homeDir?: string;
  readonly disabledSkillIds?: readonly string[];
};

/** `<dataRoot>/AGENTS.md`. Kept as it was: stats and old session records refer to it. */
export const USER_INSTRUCTION_ID = "host/user-instructions";
/** `<homeDir>/.agents/AGENTS.md`, the global file other Agent tools read too. */
export const SHARED_USER_INSTRUCTION_ID = "host/shared-user-instructions";
/** `<dataRoot>/spaces/<spaceId>/AGENTS.md`: what every member of that Space follows. Only sessions of that Space carry it. */
export const SPACE_INSTRUCTION_ID = "host/space-instructions";
/** `<workspaceRoot>/AGENTS.md`. Kept as it was. */
export const WORKSPACE_INSTRUCTION_ID = "host/workspace-instructions";
/** Every other project-chain file: the prefix plus its `/`-separated path relative to where the chain starts. */
export const PROJECT_INSTRUCTION_ID_PREFIX = "host/project-instructions/";

/** Total size each chain may load; the file that would cross it and the ones after it are skipped. */
export const RULE_CHAIN_BYTE_LIMIT = 64 * 1024;
export const PROJECT_RULE_FILE_NAMES = Object.freeze(["AGENTS.md", "CLAUDE.md", "AGENTS.local.md", "CLAUDE.local.md"]);

export function isGlobalInstructionId(id: string): boolean { return id === USER_INSTRUCTION_ID || id === SHARED_USER_INSTRUCTION_ID; }
/** Chat sessions keep the rules that do not depend on a workspace: the global chain and the Space's own file. */
export function isChatInstructionId(id: string): boolean { return isGlobalInstructionId(id) || id === SPACE_INSTRUCTION_ID; }
export function isInstructionId(id: string): boolean { return isChatInstructionId(id) || id === WORKSPACE_INSTRUCTION_ID || id.startsWith(PROJECT_INSTRUCTION_ID_PREFIX); }

type RuleCandidate = { readonly id: string; readonly title: string; readonly path: string };
type ChainResult = { readonly instructions: readonly RuntimeInstructionSource[]; readonly defaults: readonly RuntimeInstructionSource[]; readonly warnings: readonly string[]; readonly notices: readonly string[] };

/**
 * Work is a few stat/read calls per rule file: the number of files depends on directory depth, never on session length.
 * Callers reach it through the per-Turn loader (`SystemPromptService.resolveForTurn`), so it runs once per Turn.
 */
export async function prepareRuntimePromptSource(options: PrepareRuntimePromptSourceOptions): Promise<RuntimePromptSource> {
  const homeDir = options.homeDir ?? homedir();
  const [global, project, skills] = await Promise.all([
    readRuleChain(globalCandidates(options.dataRoot, homeDir)),
    findProjectDirectories(options.workspaceRoot).then(directories => readRuleChain(projectCandidates(directories, options.workspaceRoot))),
    discoverSkills({ workspaceRoot: options.workspaceRoot, dataRoot: options.dataRoot, homeDir, disabled: options.disabledSkillIds }),
  ]);
  const globalContents = new Set(global.instructions.map(item => item.content.trim()));
  const projectInstructions = project.instructions.filter(item => !globalContents.has(item.content.trim()));
  return Object.freeze({
    instructions: Object.freeze([...global.instructions, ...projectInstructions]),
    skills,
    globalInstructions: global.defaults,
    skillsLoaded: true,
    warnings: Object.freeze([...global.warnings, ...project.warnings]),
    notices: Object.freeze([...global.notices, ...project.notices]),
  });
}

/** The global chain only: what Chat sessions and the settings page see. */
export async function prepareUserPromptSource(dataRoot: string, homeDir: string = homedir()): Promise<RuntimePromptSource> {
  const chain = await readRuleChain(globalCandidates(dataRoot, homeDir));
  return Object.freeze({ instructions: chain.instructions, globalInstructions: chain.defaults, loadGlobalSkills: () => discoverSkills({ workspaceRoot: "/", roots: [], dataRoot, homeDir }), skills: new SkillCatalog(), warnings: chain.warnings, notices: chain.notices });
}

export type SpaceInstructions = { readonly path: string; readonly content: string };

/**
 * Puts a Space's instructions after the global chain and before the project chain. The Host already holds the text
 * in memory (the Space service owns the file), so this reads nothing. Blank text, or text another rule already
 * carries, adds no section.
 */
export function withSpaceInstructions(source: RuntimePromptSource, space: SpaceInstructions | undefined): RuntimePromptSource {
  const text = space?.content.trim();
  if (!space || !text || source.instructions.some(item => item.content.trim() === text)) return source;
  const rule = Object.freeze({ id: SPACE_INSTRUCTION_ID, title: "Space instructions", path: space.path, content: space.content, contentDigest: digest(space.content) });
  const global = source.instructions.filter(item => isGlobalInstructionId(item.id));
  const project = source.instructions.filter(item => !isGlobalInstructionId(item.id));
  return Object.freeze({ ...source, instructions: Object.freeze([...global, rule, ...project]) });
}

export function emptyRuntimePromptSource(): RuntimePromptSource {
  return Object.freeze({ instructions: Object.freeze([]), skills: new SkillCatalog(), warnings: Object.freeze([]) });
}

function globalCandidates(dataRoot: string, homeDir: string): readonly RuleCandidate[] {
  return [
    { id: USER_INSTRUCTION_ID, title: "User instructions", path: homePath(dataRoot, "rules") },
    { id: SHARED_USER_INSTRUCTION_ID, title: "Shared user instructions", path: join(homeDir, ".agents", "AGENTS.md") },
  ];
}

/** Directories from the nearest `.git` ancestor (file or directory) down to the workspace; just the workspace when there is none. */
async function findProjectDirectories(workspaceRoot: string): Promise<readonly string[]> {
  const chain: string[] = [];
  let current = resolve(workspaceRoot);
  for (;;) {
    chain.push(current);
    if (await exists(join(current, ".git"))) return chain.reverse();
    const parent = dirname(current);
    if (parent === current) return [resolve(workspaceRoot)];
    current = parent;
  }
}

function projectCandidates(directories: readonly string[], workspaceRoot: string): readonly RuleCandidate[] {
  const base = directories[0];
  const workspace = resolve(workspaceRoot);
  const candidates: RuleCandidate[] = [];
  for (const directory of directories) {
    for (const name of PROJECT_RULE_FILE_NAMES) {
      const path = join(directory, name);
      if (directory === workspace && name === "AGENTS.md") { candidates.push({ id: WORKSPACE_INSTRUCTION_ID, title: "Workspace instructions", path }); continue; }
      const shown = relative(base, path).split(sep).join("/");
      candidates.push({ id: `${PROJECT_INSTRUCTION_ID_PREFIX}${shown}`, title: `Project instructions: ${shown}`, path });
    }
  }
  return candidates;
}

async function readRuleChain(candidates: readonly RuleCandidate[]): Promise<ChainResult> {
  const instructions: RuntimeInstructionSource[] = [];
  const defaults: RuntimeInstructionSource[] = [];
  const warnings: string[] = [];
  const notices: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const candidate of candidates) {
    let present = false;
    try {
      const handle = await open(candidate.path, "r");
      let content: string;
      try {
        const info = await handle.stat();
        if (!info.isFile()) continue;
        present = true;
        if (info.size > RULE_CHAIN_BYTE_LIMIT) { notices.push(overBudget(candidate.path)); break; }
        // Bound the read even if the opened file grows after fstat. Work depends on
        // rule bytes (at most 64 KB + 1), never on session history.
        const buffer = Buffer.alloc(RULE_CHAIN_BYTE_LIMIT + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > RULE_CHAIN_BYTE_LIMIT) { notices.push(overBudget(candidate.path)); break; }
        content = buffer.toString("utf8", 0, length);
      } finally {
        await handle.close();
      }
      defaults.push(Object.freeze({ ...candidate, content, contentDigest: digest(content), exists: true }));
      const trimmed = content.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      const size = Buffer.byteLength(content);
      if (bytes + size > RULE_CHAIN_BYTE_LIMIT) { notices.push(overBudget(candidate.path)); break; }
      bytes += size;
      seen.add(trimmed);
      instructions.push(Object.freeze({ ...candidate, content, contentDigest: digest(content) }));
    } catch (error) {
      if (isNotFound(error)) { defaults.push(Object.freeze({ ...candidate, content: "", contentDigest: digest(""), exists: present })); continue; }
      warnings.push(`${candidate.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { instructions: Object.freeze(instructions), defaults: Object.freeze(defaults), warnings: Object.freeze(warnings), notices: Object.freeze(notices) };
}

function overBudget(path: string): string { return `Rules skipped from ${path} on: the chain is limited to ${RULE_CHAIN_BYTE_LIMIT / 1024} KB.`; }
async function exists(path: string): Promise<boolean> { try { await stat(path); return true; } catch { return false; } }
function digest(content: string): string { return createHash("sha256").update(content).digest("hex"); }
function isNotFound(error: unknown): boolean { return Boolean(error && typeof error === "object" && "code" in error && ((error as { code?: unknown }).code === "ENOENT" || (error as { code?: unknown }).code === "ENOTDIR")); }
