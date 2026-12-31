import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ServiceSettings, withOfflineSettings } from "@actspace/agent-host";
import { agentProfileFile, copyBuiltin, harnessPaths, MAIN_BRANCH, readEdit, runGit, startEdit, type EditFailure } from "@actspace/harness-repo";
import { toolChildEnv } from "@actspace/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { main } from "../cli";
import { bootCli } from "../runtime-v2/host-adapter";
import { profileService } from "../runtime-v2/profile-service";
import { loadRuntimeModule, setRuntimeLoaderForTest } from "../runtime-v2/loader";

let root: string;
let data: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "actspace check ")));
  data = join(root, "data");
  await mkdir(join(root, "scratch"));
  // 首次提交前关闭临时仓库的自动维护，避免后台 Git 在两次只读快照之间创建或删除 maintenance.lock。
  const { repo } = harnessPaths(data);
  await runGit(root, ["init", "-b", MAIN_BRANCH, repo]);
  await runGit(repo, ["config", "--local", "maintenance.auto", "false"]);
  vi.stubEnv("ACTSPACE_PLUGIN_CHECK", undefined);
  vi.stubEnv("ACTSPACE_PLUGIN_CHECK_NODE", undefined);
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try { await main(["run", "--help"]); }
  finally { output.mockRestore(); }
  expect(process.env.ACTSPACE_PLUGIN_CHECK).toBe(resolve("plugin-check.sh"));
  expect(process.env.ACTSPACE_PLUGIN_CHECK_NODE).toBe(process.execPath);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function run(cwd: string, program: string, ...args: string[]) {
  // Windows 无法直接执行 .sh，调用脚本对应的 CLI 入口。
  if (process.platform === "win32" && program.endsWith(".sh")) {
    args = [resolve("dist/cli.js"), "check", "--worktree", dirname(dirname(program)), ...args];
    program = process.execPath;
  }
  const env = toolChildEnv({
    PATH: process.env.PATH, HOME: root, TMPDIR: join(root, "scratch"), ACTSPACE_HOME: data,
    ACTSPACE_PLUGIN_CHECK: process.env.ACTSPACE_PLUGIN_CHECK, ACTSPACE_PLUGIN_CHECK_NODE: process.env.ACTSPACE_PLUGIN_CHECK_NODE,
  });
  // 在 macOS 上连临时写锁和 Git 索引刷新也禁止，阻断所有网络访问。
  const policy = `(version 1) (allow default) (deny network*) (deny file-write* (subpath ${JSON.stringify(data)}))`;
  const [command, argv] = process.platform === "darwin"
    ? ["/usr/bin/sandbox-exec", ["-p", policy, program, ...args]] as const
    : [program, args] as const;
  const result = spawnSync(command, argv, { cwd, env, encoding: "utf8", timeout: 45_000 });
  if (result.error) throw result.error;
  return result;
}

async function snapshot(liveWriter = false) {
  const lock = join("host-admin", ".writer-lock");
  const owner = join(lock, "owner.json");
  const nonce = liveWriter ? JSON.parse(await readFile(join(data, owner), "utf8")).nonce : undefined;
  const paths = (await readdir(data, { recursive: true })).sort();
  // 写入者每次续租都用自己的临时文件替换 owner.json。核对锁路径与租约身份，忽略这两处的时间戳。
  return Promise.all(paths.filter(path => !liveWriter || path !== `${owner}.${nonce}.tmp`).map(async path => {
    if (liveWriter && (path === lock || path === owner)) return [path, nonce];
    return [path, (await stat(join(data, path))).mtimeMs];
  }));
}

it("runs the shipped script from a subdirectory with a live writer, without changing the data root", async () => {
  const { record } = await startEdit(data, { name: "sample", sessionId: "s", purpose: "test" });
  const script = join(record.worktree, "scripts/check.sh");
  await withOfflineSettings(data, async () => {
    expect((await stat(join(data, "host-admin/.writer-lock"))).isDirectory()).toBe(true);
    const before = await snapshot(true);
    const clean = run(join(record.worktree, "docs"), script, "--json");
    expect(clean.status, clean.stderr).toBe(0);
    expect(JSON.parse(clean.stdout)).toEqual({ ok: true, dirty: false, failures: [] });
    expect(await snapshot(true)).toEqual(before);
  });
  await writeFile(join(record.worktree, "harness.yml"), "bundles: [");
  const before = await snapshot();
  const dirty = run(record.worktree, script, "--json");
  expect(dirty.status, dirty.stderr).toBe(0);
  expect(dirty.stderr).toContain("有未提交的改动，配置和文本只按已提交的内容检查");
  expect(JSON.parse(dirty.stdout)).toMatchObject({ ok: true, dirty: true });
  expect(await snapshot()).toEqual(before);
}, 100_000);

async function startReadEdit(agentId: string, bundle: string) {
  const { record, repo } = await startEdit(data, { name: bundle, agentId, growth: true, sessionId: agentId, purpose: "test" });
  const { worktree } = record;
  const runtime = await loadRuntimeModule();
  await copyBuiltin({
    worktree, profile: agentProfileFile(agentId), bundle, pluginIds: ["filesystem-read"],
    sourcesRoot: join(dirname(runtime.runtimeCordisConfigPath()), "dist/plugin-sources"),
    builtinManifests: new Map(runtime.PLUGIN_CATALOG.map(entry => [entry.id, entry.manifest])),
  });
  await runGit(worktree, ["add", "."]);
  await runGit(worktree, ["commit", "-m", "copy"]);
  return { repo, worktree, branch: record.branch };
}

it("checks parallel worktrees against their merge base and reads bundle users from current main without writes", async () => {
  const x = await startReadEdit("agt_x", "x-read");
  const y = await startReadEdit("agt_y", "y-read");
  async function checkY(status: number) {
    const before = await snapshot();
    const result = run(y.worktree, join(y.worktree, "scripts/check.sh"), "--json");
    expect(await snapshot()).toEqual(before);
    expect(result.status, result.stderr + result.stdout).toBe(status);
    return JSON.parse(result.stdout);
  }

  const clean = { ok: true, dirty: false, failures: [] };
  expect(await checkY(0)).toEqual(clean);
  await runGit(x.repo, ["merge", "--no-ff", "-m", "publish X", x.branch]);
  expect(await checkY(0)).toEqual(clean);

  // Y 也添加了同名同内容的包。直接和 main 比会漏掉这次改动。
  await cp(join(x.worktree, "bundles/x-read"), join(y.worktree, "bundles/x-read"), { recursive: true });
  await runGit(y.worktree, ["add", "bundles/x-read"]);
  await runGit(y.worktree, ["commit", "-m", "add x-read on Y"]);
  expect(await checkY(1)).toMatchObject({
    ok: false, dirty: false,
    failures: [{ check: "shared-bundle", file: "bundles/x-read/", message: expect.stringContaining("agt_x") }],
  });

  // 同步 main 后，x-read 已在新的合并基点里，不应再算作 Y 的改动。
  await runGit(y.worktree, ["merge", "--no-edit", "main"]);
  expect(await checkY(0)).toEqual(clean);
}, 200_000);

it("checks the reserved Agent's committed bundle and reports the bad import without next steps", async () => {
  const { worktree } = await startReadEdit("agt_sample", "sample");
  const script = join(worktree, "scripts/check.sh");
  const good = run(worktree, script);
  expect(good.status, good.stderr + good.stdout).toBe(0);

  const file = "bundles/sample/plugins/filesystem-read/src/extra.ts";
  await writeFile(join(worktree, file), '\nimport missing from "does-not-exist";\nexport { missing };\n');
  await runGit(worktree, ["add", "."]);
  await runGit(worktree, ["commit", "-m", "bad import"]);
  const before = await snapshot();
  const bad = run(worktree, script, "--json");
  expect(bad.status, bad.stderr + bad.stdout).toBe(1);
  const body = JSON.parse(bad.stdout);
  expect(body).toMatchObject({ ok: false, dirty: false });
  expect(body.failures).toContainEqual({ check: "imports", file, line: 2, column: 21, message: expect.stringContaining("does-not-exist") });
  expect(bad.stdout).not.toContain("nextStep");
  expect(await snapshot()).toEqual(before);
  const text = run(worktree, script);
  expect(text.status, text.stderr).toBe(1);
  expect(text.stdout).toContain(`imports ${file}:2:21`);
  expect(await snapshot()).toEqual(before);
}, 150_000);

it("returns 2 for usage errors and unrelated checkouts", async () => {
  const entry = resolve("dist/cli.js");
  expect(run(root, process.execPath, entry, "check").status).toBe(2);
  const directory = join(data, "harness/worktrees/unrelated");
  await mkdir(directory, { recursive: true });
  await runGit(directory, ["init", "-b", "main"]);
  expect(run(root, process.execPath, entry, "check", "--worktree", directory).status).toBe(2);
}, 60_000);

async function put(directory: string, path: string, text: string) {
  const file = join(directory, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

it("matches the Host gate for the same commits of a roster Agent under Seatbelt", async () => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("ACTSPACE_HOME", data);
  const skill = (base = "") => `---\nname: check-notes\ndescription: 核对记录\n${base}---\n`;
  await put(data, "skills/check-notes/SKILL.md", skill() + "核对记录。\n");
  const settings = await ServiceSettings.readOnly(data);
  const { profile } = await bootCli({
    kind: "cli-run", settings, workspace: root, dataRoot: data, permissionMode: "default", mock: true, persistentArtifacts: false,
  });
  const cases: { name: string; worktree: string; commit: string; failures: EditFailure[] }[] = [];
  try {
    const { id: agentId } = await profileService(profile, "space.roster")!.create({ name: "核对员" });
    const sessionId = "check-session";
    await profileService(profile, "session.runtime")!.create(sessionId, root, "agent", undefined, undefined, { agentId });
    const agent = profileService(profile, "agent.runtime")!;
    const lease = await agent.harnesses.acquire(agentId);
    try {
      const live = lease.getService<import("@actspace/shared").ContextTextsService>("context.texts");
      expect(live?.entry("tool/read_file/description")).toBeDefined();
      const edits = await agent.pluginEdits();
      const texts = profileService(profile, "context.texts")!;
      expect(texts.entry("tool/read_file/description")).toBeDefined();
      await vi.waitFor(() => expect(texts.entry("skills/check-notes")?.defaultDigest).toBeTruthy(), { timeout: 5000 });
      const digest = texts.entry("skills/check-notes")!.defaultDigest;
      const append = "---\nmode: append\n---\n读大文件时先分段读取。\n";
      const proposals = [
        ["read", "tool/read_file/description.md", append],
        ["prompt", "system/core/output-choice.md", append],
        ["skill", "skills/check-notes/SKILL.md", skill(`base: ${digest}\n`) + "逐条核对。\n"],
        ["new-tool", "tool/word_count/description.md", append],
        ["invalid-tool", "tool/missing_tool/description.md", append],
        ["stale-skill", "skills/check-notes/SKILL.md", skill("base: 000000000000\n") + "旧版本。\n"],
      ] as const;
      for (const [name, path, content] of proposals) {
        const { record, repo } = await edits.start({ sessionId, name, purpose: name });
        expect(record.agentId).toBe(agentId);
        expect(record.growth).toBeUndefined();
        const { branch, worktree } = record;
        await runGit(repo, ["worktree", "add", "-b", branch, worktree, "main"]);
        const bundle = name === "new-tool" ? "tool-bundle" : name;
        const dir = join(worktree, "bundles", bundle);
        await put(worktree, agentProfileFile(agentId), `bundles: [${bundle}]\noverrides: []\n`);
        if (name === "new-tool") {
          await cp(resolve("../../packages/skill/official-skills/skills/actspace-docs/templates/tool-bundle"), dir, { recursive: true });
        } else {
          await put(dir, "package.json", JSON.stringify({ name, version: "1.0.0", description: name, type: "module" }));
          await put(dir, "patch.yml", "[]\n");
        }
        await put(dir, "context/" + path, content);
        await runGit(worktree, ["add", "."]);
        await runGit(worktree, ["commit", "-m", name]);
        const commit = (await runGit(worktree, ["rev-parse", "HEAD"])).stdout.trim();
        // 真正试合、检查、构建，到审批时停止，保留原提交给 CLI。
        const gate = await edits.submit(name, name, { sessionId, signal: AbortSignal.abort() }, {}, { sessionId });
        const invalid = name === "invalid-tool" || name === "stale-skill";
        expect(gate.application, JSON.stringify(gate)).toBe(invalid ? "check-failed" : "rejected");
        if (invalid) expect(gate.failures).toMatchObject([{ check: "texts", file: `bundles/${bundle}/context/${path}` }]);
        expect((await readEdit(data, record.name))?.submittedCommit).toBe(commit);
        cases.push({ name, worktree, commit, failures: gate.failures ?? [] });
      }
    } finally { await lease.release(); }
  } finally { await profile.shutdown(); await settings.dispose(); }

  for (const { name, worktree, commit, failures } of cases) {
    expect((await runGit(worktree, ["rev-parse", "HEAD"])).stdout.trim()).toBe(commit);
    const before = await snapshot();
    const result = run(worktree, join(worktree, "scripts/check.sh"), "--json");
    expect(await snapshot()).toEqual(before);
    expect.soft(result.status, name + result.stderr + result.stdout).toBe(failures.length ? 1 : 0);
    expect.soft(JSON.parse(result.stdout), name).toEqual({
      ok: !failures.length, dirty: false,
      failures: failures.map(({ check, file, line, column, message }) => ({ check, file, line, column, message })),
    });
  }
}, 180_000);

it.each(["mount", "texts"])("returns 2 when the check environment lacks %s", async fault => {
  vi.stubEnv("HOME", root);
  const { record } = await startEdit(data, { name: "environment", sessionId: "s", purpose: "test" });
  const runtime = await loadRuntimeModule();
  setRuntimeLoaderForTest(async () => ({
    ...runtime,
    bootProfileRuntime: async options => {
      const profile = await runtime.bootProfileRuntime(options);
      if (fault === "mount") {
        vi.spyOn(profileService(profile, "agent.runtime")!.harnesses, "running").mockReturnValue(undefined);
      } else {
        const texts = profileService(profile, "context.texts")!;
        const original = texts.entry.bind(texts);
        vi.spyOn(texts, "entry").mockImplementation(id => id === "system/core/output-choice" ? undefined : original(id));
      }
      return profile;
    },
    mountHarness: async () => { throw new Error("test mount failure"); },
  }));
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const error = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    expect(await main(["check", "--worktree", record.worktree, "--json"])).toBe(2);
    expect(error.mock.calls.flat().join("")).toContain(fault === "mount" ? "test mount failure" : "system/core/output-choice");
    expect(output).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    setRuntimeLoaderForTest();
  }
}, 60_000);
