import { link, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAIN_AGENT_DESCRIPTOR } from "@actspace/agent";
import { ContextSourceRegistry, type Context } from "@actspace/context-engine";
import { SkillCatalog } from "@actspace/skill";
import { createSelectedSkillContributor } from "../skills/contributor.js";
import { AgentScope } from "@actspace/scope";
import { RequestAssembler } from "../assembler.js";
import { createCoreContributors } from "../core-contributors.js";
import { RULE_CHAIN_BYTE_LIMIT, emptyRuntimePromptSource, isInstructionId, prepareRuntimePromptSource, prepareUserPromptSource, withSpaceInstructions } from "../host-context.js";
import { ContributorRegistry } from "../registry.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("runtime Prompt sources", () => {
  it("names a missing or no longer readable selection without exposing filesystem errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-missing-selection-")); roots.push(root);
    const catalog = new SkillCatalog([{ id: "gone", name: "本地卡片", description: "仅测试", path: join(root, "SKILL.md"),
      contentDigest: "before", source: "actspace-home" }]);
    const input: Context = { request: { sessionId: "s", requestId: "r", routeId: "route", model: "model", options: {} },
      content: { system: { sections: [], modelFacts: [] }, conversation: { entries: [], replaceGeneration: 0 }, tools: [], supplements: [] },
      status: { throughJournalSeq: -1, cycle: 0, paths: [], facts: [], plugins: {} } };
    for (const id of ["gone", "disabled", "../not-a-skill"]) {
      const registry = new ContextSourceRegistry();
      registry.register({ id: "context-skills", owner: "actspace.context-skills", order: 30, criticality: "required", fields: ["system"],
        get: async () => { await createSelectedSkillContributor(catalog, "main", [id]).resolve({} as never); } });
      const label = id.startsWith(".") ? "" : `「${id}」`;
      await expect(registry.apply(input)).rejects.toMatchObject({ message: `所选 Skill${label}已不可用。请移除后重新发送。` });
    }
  });

  it("keeps the catalog in the prefix and appends the selected Skill only to user input", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-prompt-source-")); roots.push(root);
    const dataRoot = join(root, "data"); const workspaceRoot = join(root, "workspace"); const homeDir = join(root, "home");
    await mkdir(join(workspaceRoot, ".actspace/skills/review"), { recursive: true });
    await mkdir(dataRoot, { recursive: true });
    await writeFile(join(dataRoot, "AGENTS.md"), "USER_RULE", "utf8");
    await writeFile(join(workspaceRoot, "AGENTS.md"), "WORKSPACE_RULE", "utf8");
    await writeFile(join(workspaceRoot, ".actspace/skills/review/SKILL.md"), "---\nname: review\ndescription: Review repository changes.\n---\nSELECTED_SKILL_BODY\n", "utf8");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot, homeDir });
    const scope = new AgentScope(MAIN_AGENT_DESCRIPTOR.id, undefined, "main:test"); const registry = new ContributorRegistry();
    for (const contributor of createCoreContributors({ scopeId: scope.identity.scopeId, agent: MAIN_AGENT_DESCRIPTOR, host: { hostKind: "desktop", capabilityCeiling: ["filesystem.read", "approval"], runtimeContract: "actspace.runtime.v2", invocationId: "test", workspaceRef: workspaceRoot }, workspaceRoot, instructions: source.instructions, skills: source.skills })) registry.register(scope, contributor);
    const assembler = new RequestAssembler({ registry, prepare: async () => ({ route: "default", model: "default", registrationId: "registration", adapterVersion: "test", defaults: {}, retryPolicy: {} }) });
    const snapshot = await assembler.assemble({ sessionId: "session", turnId: "turn", stepId: "step", scope, surface: [{ role: "user", content: "hello" }], hostFacts: { agentRunId: "run" }, selectedSkillIds: ["review"] }, [], {}, "composition", "host");
    expect(snapshot.renderedSystemPrompt).toContain("You are ActSpace");
    expect(snapshot.renderedSystemPrompt).toContain("USER_RULE");
    expect(snapshot.renderedSystemPrompt).toContain("WORKSPACE_RULE");
    expect(snapshot.renderedSystemPrompt).not.toContain("SELECTED_SKILL_BODY");
    expect(snapshot.renderedSystemPrompt).toContain(source.skills.get("review")!.contentDigest);
    expect(snapshot.renderedSystemPrompt).not.toMatch(/"capabilities"|workspaceRef|hostKind|runtimeContract|workspaceRoot/);
    expect(snapshot.messages).toEqual([{ role: "user", content: "hello" }, { role: "user", content: expect.stringContaining("SELECTED_SKILL_BODY") }]);
    const cleared = await assembler.assembleCandidate({ sessionId: "session", turnId: "next", stepId: "step", scope, surface: [{ role: "user", content: "again" }], hostFacts: {}, selectedSkillIds: [] }, [], {});
    expect(cleared.renderedSystemPrompt).toBe(snapshot.renderedSystemPrompt);
    expect(cleared.messages).toEqual([{ role: "user", content: "again" }]);
    expect(JSON.stringify(snapshot.facts)).toContain("SKILL.md");
    expect(JSON.stringify(snapshot.modelFacts)).not.toContain('"selected"');
    expect(JSON.stringify(snapshot.contributorProvenance)).toContain("contentDigest");
    await scope.dispose();
    expect(registry.visible(scope)).toEqual([]);
  });

  it("keeps Chat prompts free of workspace instructions and Skill catalog entries", async () => {
    const scope = new AgentScope("actspace.chat", undefined, "main:chat");
    const registry = new ContributorRegistry();
    for (const contributor of createCoreContributors({
      scopeId: scope.identity.scopeId,
      agent: { ...MAIN_AGENT_DESCRIPTOR, id: "actspace.chat", presetId: "actspace.chat" },
      host: { hostKind: "desktop", capabilityCeiling: ["network.provider", "filesystem.read"], runtimeContract: "actspace.runtime.v2", invocationId: "dynamic", workspaceRef: "/workspace" },
      workspaceRoot: "/workspace",
      instructions: [
        { id: "host/user-instructions", title: "User instructions", path: "/data/AGENTS.md", content: "USER_RULE", contentDigest: "user-digest" },
        { id: "host/shared-user-instructions", title: "Shared user instructions", path: "/home/.agents/AGENTS.md", content: "SHARED_RULE", contentDigest: "shared-digest" },
        { id: "host/space-instructions", title: "Space instructions", path: "/data/spaces/spc_1/AGENTS.md", content: "SPACE_RULE", contentDigest: "space-digest" },
        { id: "host/workspace-instructions", title: "Workspace instructions", path: "/workspace/AGENTS.md", content: "WORKSPACE_RULE", contentDigest: "workspace-digest" },
        { id: "host/project-instructions/CLAUDE.md", title: "Project instructions: CLAUDE.md", path: "/workspace/CLAUDE.md", content: "PROJECT_RULE", contentDigest: "project-digest" },
      ],
      skills: [{ id: "review", name: "review", description: "Review", path: "/workspace/SKILL.md", content: "SKILL_BODY" }],
      profile: "chat",
    })) registry.register(scope, contributor);
    const assembler = new RequestAssembler({ registry, prepare: async () => ({ route: "default", model: "default", registrationId: "registration", adapterVersion: "test", defaults: {}, retryPolicy: {} }) });
    const snapshot = await assembler.assemble({ sessionId: "session", turnId: "turn", stepId: "step", scope, surface: [{ role: "user", content: "hello" }], hostFacts: { agentRunId: "run" }, selectedSkillIds: ["review"] }, [], {}, "composition", "host");
    expect(snapshot.renderedSystemPrompt).toContain("USER_RULE");
    expect(snapshot.renderedSystemPrompt).toContain("SHARED_RULE");
    // A Chat member of a Space still follows that Space's instructions: they do not depend on a workspace.
    expect(snapshot.renderedSystemPrompt).toContain("SPACE_RULE");
    expect(snapshot.renderedSystemPrompt).not.toContain("WORKSPACE_RULE");
    expect(snapshot.renderedSystemPrompt).not.toContain("PROJECT_RULE");
    expect(snapshot.renderedSystemPrompt).not.toContain("SKILL_BODY");
    expect(snapshot.renderedSystemPrompt).not.toContain("/workspace");
    expect(snapshot.renderedSystemPrompt).not.toContain("dynamic");
    await scope.dispose();
  });
});

describe("Space instructions", () => {
  const rule = (id: string, content: string) => ({ id, title: id, path: `/${id}`, content, contentDigest: id });
  const source = (...instructions: ReturnType<typeof rule>[]) => ({ ...emptyRuntimePromptSource(), instructions });
  const space = { path: "/data/spaces/spc_1/AGENTS.md", content: "SPACE_RULE\n" };

  it("sits after the global chain and before the project chain, as a rule with the Space file's path", () => {
    const before = source(rule("host/user-instructions", "USER"), rule("host/shared-user-instructions", "SHARED"), rule("host/workspace-instructions", "WORK"), rule("host/project-instructions/CLAUDE.md", "PROJECT"));
    const after = withSpaceInstructions(before, space);
    expect(after.instructions.map(item => item.id)).toEqual(["host/user-instructions", "host/shared-user-instructions", "host/space-instructions", "host/workspace-instructions", "host/project-instructions/CLAUDE.md"]);
    expect(after.instructions[2]).toMatchObject({ path: space.path, content: space.content, contentDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(isInstructionId("host/space-instructions")).toBe(true);
    expect(after.skills).toBe(before.skills);
    expect(withSpaceInstructions(source(), space).instructions.map(item => item.id)).toEqual(["host/space-instructions"]);
  });

  it("adds nothing for a session outside a Space, for blank text, or for text another rule already carries", () => {
    const before = source(rule("host/user-instructions", "USER"), rule("host/workspace-instructions", "SPACE_RULE"));
    expect(withSpaceInstructions(before, undefined)).toBe(before);
    expect(withSpaceInstructions(before, { ...space, content: " \n" })).toBe(before);
    expect(withSpaceInstructions(before, space)).toBe(before);
  });

  it("gives the same digest for the same text and a new one when the text changes", () => {
    const digestOf = (content: string) => withSpaceInstructions(source(), { ...space, content }).instructions[0]!.contentDigest;
    expect(digestOf("one")).toBe(digestOf("one"));
    expect(digestOf("one")).not.toBe(digestOf("two"));
  });
});

describe("rule files", () => {
  type Layout = { dataRoot: string; homeDir: string; repo: string; workspace: string };
  async function layout(): Promise<Layout> {
    const root = await mkdtemp(join(tmpdir(), "actspace-rules-")); roots.push(root);
    const value = { dataRoot: join(root, "data"), homeDir: join(root, "home"), repo: join(root, "repo"), workspace: join(root, "repo", "packages", "app") };
    await Promise.all([value.dataRoot, join(value.homeDir, ".agents"), join(value.homeDir, ".claude"), value.workspace].map(path => mkdir(path, { recursive: true })));
    await mkdir(join(value.repo, ".git"));
    return value;
  }
  const put = (path: string, content: string) => writeFile(path, content, "utf8");
  const ids = (source: { instructions: readonly { id: string }[] }) => source.instructions.map(item => item.id);
  const contents = (source: { instructions: readonly { content: string }[] }) => source.instructions.map(item => item.content);

  it("reads the global chain first: <dataRoot>/AGENTS.md then ~/.agents/AGENTS.md", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    await put(join(homeDir, ".agents", "AGENTS.md"), "SHARED");
    await put(join(dataRoot, "AGENTS.md"), "HOME");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(ids(source)).toEqual(["host/user-instructions", "host/shared-user-instructions"]);
    expect(contents(source)).toEqual(["HOME", "SHARED"]);
    expect(source.instructions[1]?.path).toBe(join(homeDir, ".agents", "AGENTS.md"));
    expect(ids(await prepareUserPromptSource(dataRoot, homeDir))).toEqual(["host/user-instructions", "host/shared-user-instructions"]);
  });

  it("works with only ~/.agents/AGENTS.md", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    await put(join(homeDir, ".agents", "AGENTS.md"), "SHARED");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(ids(source)).toEqual(["host/shared-user-instructions"]);
    expect(ids(await prepareUserPromptSource(dataRoot, join(homeDir, "missing")))).toEqual([]);
  });

  it("reads the project chain from the git root down to the workspace, four names per directory", async () => {
    const { dataRoot, homeDir, repo, workspace } = await layout();
    const middle = join(repo, "packages");
    for (const [directory, label] of [[repo, "ROOT"], [middle, "MID"], [workspace, "WS"]] as const) {
      for (const name of ["CLAUDE.local.md", "AGENTS.local.md", "CLAUDE.md", "AGENTS.md"]) await put(join(directory, name), `${label}:${name}`);
    }
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(contents(source)).toEqual([
      "ROOT:AGENTS.md", "ROOT:CLAUDE.md", "ROOT:AGENTS.local.md", "ROOT:CLAUDE.local.md",
      "MID:AGENTS.md", "MID:CLAUDE.md", "MID:AGENTS.local.md", "MID:CLAUDE.local.md",
      "WS:AGENTS.md", "WS:CLAUDE.md", "WS:AGENTS.local.md", "WS:CLAUDE.local.md",
    ]);
    expect(ids(source)).toEqual([
      "host/project-instructions/AGENTS.md", "host/project-instructions/CLAUDE.md", "host/project-instructions/AGENTS.local.md", "host/project-instructions/CLAUDE.local.md",
      "host/project-instructions/packages/AGENTS.md", "host/project-instructions/packages/CLAUDE.md", "host/project-instructions/packages/AGENTS.local.md", "host/project-instructions/packages/CLAUDE.local.md",
      "host/workspace-instructions", "host/project-instructions/packages/app/CLAUDE.md", "host/project-instructions/packages/app/AGENTS.local.md", "host/project-instructions/packages/app/CLAUDE.local.md",
    ]);
    expect(source.instructions.map(item => item.path)[8]).toBe(join(workspace, "AGENTS.md"));
    expect(new Set(ids(source)).size).toBe(ids(source).length);
  });

  it("reads only the workspace directory when no .git is above it", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-rules-nogit-")); roots.push(root);
    const parent = join(root, "parent"); const workspace = join(parent, "work"); const homeDir = join(root, "home");
    await mkdir(workspace, { recursive: true }); await mkdir(homeDir);
    await put(join(parent, "AGENTS.md"), "PARENT"); await put(join(workspace, "CLAUDE.md"), "WS");
    const source = await prepareRuntimePromptSource({ dataRoot: join(root, "data"), workspaceRoot: workspace, homeDir });
    expect(contents(source)).toEqual(["WS"]);
    expect(ids(source)).toEqual(["host/project-instructions/CLAUDE.md"]);
  });

  it("treats a .git file (worktree) like a .git directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-rules-worktree-")); roots.push(root);
    const tree = join(root, "tree"); const workspace = join(tree, "sub"); const homeDir = join(root, "home");
    await mkdir(workspace, { recursive: true }); await mkdir(homeDir);
    await put(join(tree, ".git"), "gitdir: /elsewhere\n"); await put(join(tree, "AGENTS.md"), "TREE"); await put(join(workspace, "AGENTS.md"), "SUB");
    const source = await prepareRuntimePromptSource({ dataRoot: join(root, "data"), workspaceRoot: workspace, homeDir });
    expect(contents(source)).toEqual(["TREE", "SUB"]);
    expect(ids(source)).toEqual(["host/project-instructions/AGENTS.md", "host/workspace-instructions"]);
  });

  it("keeps the workspace id when the workspace is the git root", async () => {
    const { dataRoot, homeDir, repo } = await layout();
    await put(join(repo, "AGENTS.md"), "A"); await put(join(repo, "CLAUDE.md"), "B");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: repo, homeDir });
    expect(ids(source)).toEqual(["host/workspace-instructions", "host/project-instructions/CLAUDE.md"]);
  });

  it("drops a CLAUDE.md that repeats AGENTS.md (same text, whitespace aside), including symlinks and global copies", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    await put(join(workspace, "AGENTS.md"), "SAME\n");
    await put(join(workspace, "CLAUDE.md"), "  SAME");
    const alias = process.platform === "win32" ? link : symlink;
    await alias(join(workspace, "AGENTS.md"), join(workspace, "AGENTS.local.md"));
    await put(join(workspace, "CLAUDE.local.md"), "GLOBAL TEXT");
    await put(join(dataRoot, "AGENTS.md"), "GLOBAL TEXT");
    await put(join(homeDir, ".agents", "AGENTS.md"), "   ");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(ids(source)).toEqual(["host/user-instructions", "host/workspace-instructions"]);
    expect(source.warnings).toEqual([]);
  });

  it("stops a chain at 64 KB with a notice naming the first skipped file", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    const half = "x".repeat(RULE_CHAIN_BYTE_LIMIT / 2 - 10);
    await put(join(workspace, "AGENTS.md"), half);
    await put(join(workspace, "CLAUDE.md"), `${half}y`.padEnd(RULE_CHAIN_BYTE_LIMIT / 2 + 100, "y"));
    await put(join(workspace, "AGENTS.local.md"), "small but after the limit");
    await put(join(dataRoot, "AGENTS.md"), "GLOBAL");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(ids(source)).toEqual(["host/user-instructions", "host/workspace-instructions"]);
    expect(source.warnings).toEqual([]);
    expect(source.notices).toEqual([expect.stringContaining(join(workspace, "CLAUDE.md"))]);
    expect(source.notices?.[0]).toContain("64 KB");
  });

  it("does not read a single file larger than the limit into the prompt", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    await put(join(dataRoot, "AGENTS.md"), "x".repeat(RULE_CHAIN_BYTE_LIMIT + 1));
    const source = await prepareUserPromptSource(dataRoot, homeDir);
    expect(source.instructions).toEqual([]);
    expect(source.notices).toHaveLength(1);
    expect((await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir })).instructions).toEqual([]);
  });

  it("never reads ~/.claude/CLAUDE.md", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    await put(join(homeDir, ".claude", "CLAUDE.md"), "FOR CLAUDE CODE ONLY");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(source.instructions).toEqual([]);
    expect((await prepareUserPromptSource(dataRoot, homeDir)).instructions).toEqual([]);
  });

  it("scans skills in the designed order: workspace roots, <dataRoot>/skills, ~/.agents, ~/.claude", async () => {
    const { dataRoot, homeDir, workspace } = await layout();
    const skill = async (base: string, name: string, label: string) => { await mkdir(join(base, name), { recursive: true }); await put(join(base, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${label}\n---\nbody`); };
    await skill(join(dataRoot, "skills"), "shared", "home");
    await skill(join(homeDir, ".agents", "skills"), "shared", "agents-user");
    await skill(join(homeDir, ".claude", "skills"), "claude-only", "claude-user");
    await skill(join(workspace, ".claude", "skills"), "shared", "workspace-claude");
    const source = await prepareRuntimePromptSource({ dataRoot, workspaceRoot: workspace, homeDir });
    expect(source.skills.get("shared")?.source).toBe(".claude/skills");
    expect(source.skills.get("claude-only")?.source).toBe("claude-user");
  });
});
