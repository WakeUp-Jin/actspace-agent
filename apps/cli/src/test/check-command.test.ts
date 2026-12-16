import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { withOfflineSettings } from "@actspace/agent-host";
import { agentProfileFile, copyBuiltin, runGit, startEdit } from "@actspace/harness-repo";
import { toolChildEnv } from "@actspace/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { main } from "../cli";
import { loadRuntimeModule } from "../runtime-v2/loader";

let root: string;
let data: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "actspace check ")));
  data = join(root, "data");
  await mkdir(join(root, "scratch"));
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

async function snapshot() {
  const paths = (await readdir(data, { recursive: true })).sort();
  return Promise.all(paths.map(async path => [path, (await stat(join(data, path))).mtimeMs]));
}

it("runs the shipped script from a subdirectory with a live writer, without changing the data root", async () => {
  const { record } = await startEdit(data, { name: "sample", sessionId: "s", purpose: "test" });
  const script = join(record.worktree, "scripts/check.sh");
  await withOfflineSettings(data, async () => {
    expect((await stat(join(data, "host-admin/.writer-lock"))).isDirectory()).toBe(true);
    const before = await snapshot();
    const clean = run(join(record.worktree, "docs"), script, "--json");
    expect(clean.status, clean.stderr).toBe(0);
    expect(JSON.parse(clean.stdout)).toEqual({ ok: true, dirty: false, failures: [] });
    expect(await snapshot()).toEqual(before);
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
