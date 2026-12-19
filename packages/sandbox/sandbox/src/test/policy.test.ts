import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalPath, resolvePolicy, sandboxTemplate, templateCapabilities } from "../policy.js";
import { homePath } from "@actspace/shared";
import type { SandboxRequest } from "../types.js";

const home = resolve("/Users/agent");
const work = resolve("/work");
const scratch = resolve("/scratch");
const template = sandboxTemplate("tool", { homeDir: home, platform: "darwin" })!;
const request = (overrides: Partial<SandboxRequest> = {}): SandboxRequest => ({ purpose: "tool", isolation: "sandboxed", argv: ["/bin/zsh", "-lc", "true"], cwd: work, env: { A: "1" }, scratchDir: scratch, filesystem: { readWrite: [work, scratch] }, ...overrides });

describe("sandbox policy", () => {
  it("merges the tool template over defaults and derives git write protection for each writable root", async () => {
    const resolved = await resolvePolicy(request(), template);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.policy.network).toEqual({ mode: "unrestricted" });
    expect(resolved.policy.filesystem.read).toEqual({ mode: "all" });
    expect(resolved.policy.filesystem.denyRead).toEqual(expect.arrayContaining([join(home, ".ssh"), join(home, ".aws"), join(home, "Library/Keychains"), resolve("/Library/Keychains")]));
    expect(resolved.policy.filesystem.denyWrite).toEqual([join(scratch, ".git/config"), join(scratch, ".git/hooks"), join(work, ".git/config"), join(work, ".git/hooks")]);
    expect(resolved.policy.requiredCapabilities).toEqual(["filesystem.read-deny", "filesystem.write", "filesystem.write-deny", "process.inherit"]);
    expect(Object.isFrozen(resolved.policy)).toBe(true);
  });

  it("only grants the linked tree and common git metadata, requiring real write protection", async () => {
    const repo = resolve("/data/harness/repo");
    const worktree = resolve("/data/harness/worktrees/edit");
    const pluginEdits = [{ repo, worktree }];
    for (const platform of ["darwin", "linux"] as const) {
      const result = await resolvePolicy(request({ pluginEdits }), sandboxTemplate("tool", { homeDir: home, platform }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.policy.filesystem.readWrite).toEqual([join(repo, ".git"), worktree, scratch, work]);
      expect(result.policy.filesystem.denyWrite).toEqual(expect.arrayContaining([join(repo, ".git/hooks"), join(repo, ".git/config")]));
      expect(result.policy.requiredCapabilities).toContain("filesystem.write-deny");
    }
    for (const root of [resolve("/data"), repo, resolve("/data/harness/worktrees/other")]) {
      expect(await resolvePolicy(request({ pluginEdits, filesystem: { readWrite: [root] } }), template)).toMatchObject({ ok: false });
    }
  });

  it("rejects a redirected session scratch mount at policy resolution", async ({ onTestFinished }) => {
    const base = await canonicalPath(await mkdtemp(join(tmpdir(), "session-scripts-")));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    const scratchDir = join(base, "session");
    const sibling = join(base, "other");
    await mkdir(sibling);
    await symlink(sibling, scratchDir, process.platform === "win32" ? "junction" : "dir");
    const run = request({ scratchDir, env: { ACTSPACE_SCRATCH: scratchDir }, filesystem: { readWrite: [work, scratchDir] } });
    expect(await resolvePolicy(run, template)).toMatchObject({ ok: false, reasons: [expect.stringContaining("scratch")] });
  });

  it("rejects a registered worktree redirected to another directory", async ({ onTestFinished }) => {
    const base = await canonicalPath(await mkdtemp(join(tmpdir(), "plugin-edits-")));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    const repo = join(base, "repo");
    const worktree = join(base, "worktrees", "edit");
    await mkdir(repo);
    await mkdir(join(base, "worktrees"));
    await symlink(repo, worktree, process.platform === "win32" ? "junction" : "dir");
    expect(await resolvePolicy(request({ pluginEdits: [{ repo, worktree }] }), template)).toMatchObject({ ok: false });
  });

  it("allows narrowing the network but never widening it", async () => {
    const blocked = await resolvePolicy(request({ network: { mode: "blocked" } }), template);
    expect(blocked.ok && blocked.policy.requiredCapabilities).toContain("network.blocked");
    const narrow = { ...template, network: { mode: "blocked" as const } };
    const widened = await resolvePolicy(request({ network: { mode: "unrestricted" } }), narrow);
    expect(widened).toEqual({ ok: false, reasons: [expect.stringContaining("wider")] });
  });

  it("rejects writable paths that overlap denied reads, relative paths, and missing templates", async () => {
    expect(await resolvePolicy(request({ filesystem: { readWrite: [home] } }), template)).toEqual({ ok: false, reasons: expect.arrayContaining([expect.stringContaining(join(home, ".ssh"))]) });
    expect(await resolvePolicy(request({ filesystem: { readWrite: [join(home, ".ssh/keys")] } }), template)).toMatchObject({ ok: false });
    expect(await resolvePolicy(request({ filesystem: { readWrite: [resolve("/")] } }), template)).toMatchObject({ ok: false });
    expect(await resolvePolicy(request({ cwd: "relative" }), template)).toMatchObject({ ok: false });
    expect(await resolvePolicy(request({ argv: [] }), template)).toMatchObject({ ok: false });
    expect(await resolvePolicy(request(), undefined)).toEqual({ ok: false, reasons: ['No sandbox template for purpose "tool".'] });
  });

  it("treats a name that merely starts with two dots as inside its parent", async () => {
    // 可写目录里面有一个禁止读取的 `..secrets`，两者重叠，要拒绝。
    const overlapping = await resolvePolicy(request({ filesystem: { readWrite: [work], denyRead: [join(work, "..secrets")] } }), template);
    expect(overlapping).toEqual({ ok: false, reasons: [`Writable path ${work} overlaps denied read path ${join(work, "..secrets")}.`] });
    // 模板只允许读 /data 时，/data/..cache 在里面，/data/../etc 不在。
    const narrow = { ...template, read: { mode: "only" as const, paths: [resolve("/data")] } };
    expect(await resolvePolicy(request({ filesystem: { readWrite: [work], read: { mode: "only", paths: [resolve("/data/..cache")] } } }), narrow)).toMatchObject({ ok: true });
    expect(await resolvePolicy(request({ filesystem: { readWrite: [work], read: { mode: "only", paths: ["/data/../etc"] } } }), narrow)).toEqual({ ok: false, reasons: [expect.stringContaining("Read access is wider")] });
  });

  it("fingerprints limits only, stably", async () => {
    const a = await resolvePolicy(request(), template);
    const b = await resolvePolicy(request({ argv: ["/bin/sh", "-c", "other"], env: { B: "2" }, filesystem: { readWrite: [scratch, work] } }), template);
    const c = await resolvePolicy(request({ network: { mode: "blocked" } }), template);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;
    expect(a.policy.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.policy.fingerprint).toBe(b.policy.fingerprint);
    expect(a.policy.fingerprint).not.toBe(c.policy.fingerprint);
  });

  it("reports template capabilities and platform-specific private paths", () => {
    expect(templateCapabilities(template)).toEqual(["filesystem.read-deny", "filesystem.write", "filesystem.write-deny", "process.inherit"]);
    const linux = sandboxTemplate("tool", { homeDir: resolve("/home/agent"), platform: "linux" })!;
    expect(linux.denyRead).toContain(resolve("/home/agent/.local/share/keyrings"));
    expect(linux.denyWriteWithinWritable).toEqual([]);
    expect(linux.guardedWithinWritable).toEqual([".git/hooks", ".git/config"]);
    expect(templateCapabilities(linux)).not.toContain("filesystem.write-deny");
    expect(template.guardedWithinWritable).toBeUndefined();
    expect(template.denyWriteWithinWritable).toEqual([".git/hooks", ".git/config"]);
    expect(linux.denyRead.some(path => path.includes("Library"))).toBe(false);
  });

  it("tool: allowlist requests are normalized and validated", async () => {
    const run = (network?: SandboxRequest["network"], extra: Partial<SandboxRequest> = {}) => resolvePolicy(request({ filesystem: { readWrite: ["/eval"] }, ...network ? { network } : {}, ...extra }), template);
    const resolved = await run({ mode: "allowlist", domains: ["API.Example.com.", "api.example.com", "b.example.com"], localPorts: [8080, 8080, 3000], upstreamProxy: "127.0.0.1:7897" });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.policy.network).toEqual({ mode: "allowlist", domains: ["api.example.com", "b.example.com"], localPorts: [3000, 8080], upstreamProxy: "127.0.0.1:7897" });
    expect(resolved.policy.filesystem.denyRead).toContain(join(home, ".ssh"));
    expect(resolved.policy.requiredCapabilities).toEqual(["filesystem.read-deny", "filesystem.write", "filesystem.write-deny", "network.allowlist", "network.local-ports", "network.upstream-proxy", "process.inherit"]);
    expect(await run({ mode: "allowlist", domains: [] })).toEqual({ ok: false, reasons: [expect.stringContaining("at least one domain")] });
    expect(await run({ mode: "allowlist", domains: [], localPorts: [11434] })).toMatchObject({ ok: true });
    expect(await run({ mode: "allowlist", domains: ["https://api.example.com"] })).toEqual({ ok: false, reasons: [expect.stringContaining("Invalid allowlist domain")] });
    expect(await run({ mode: "allowlist", domains: ["a.com"], localPorts: [0] })).toEqual({ ok: false, reasons: ["Invalid local port: 0"] });
    expect(await run({ mode: "allowlist", domains: ["a.com"], upstreamProxy: "http://proxy:80" })).toEqual({ ok: false, reasons: [expect.stringContaining("host:port")] });
    expect(await run({ mode: "allowlist", domains: ["a.com"] }, { limits: { memoryBytes: -1 } })).toEqual({ ok: false, reasons: ["limits must be positive integers."] });
    const limited = await run({ mode: "allowlist", domains: ["a.com"], credentials: [{ domain: "a.com", header: "Authorization", source: { env: "KEY" } }] }, { limits: { cpuSeconds: 60 } });
    expect(limited.ok && limited.policy.requiredCapabilities).toEqual(expect.arrayContaining(["network.credential-injection", "process.resource-limits"]));
    expect(limited.ok && limited.policy.limits).toEqual({ cpuSeconds: 60 });
  });

  it("tool: an allowlist is narrower than unrestricted; a fixed allowlist template caps domains, ports and proxy", async () => {
    expect(await resolvePolicy(request({ network: { mode: "allowlist", domains: ["a.com"] } }), template)).toMatchObject({ ok: true, policy: { network: { mode: "allowlist", domains: ["a.com"] } } });
    const fixed = { ...template, network: { mode: "allowlist" as const, domains: ["a.com", "b.com"], localPorts: [80] } };
    expect(await resolvePolicy(request({ network: { mode: "allowlist", domains: ["b.com"], localPorts: [80] } }), fixed)).toMatchObject({ ok: true });
    for (const network of [{ domains: ["c.com"] }, { domains: ["a.com"], localPorts: [81] }, { domains: ["a.com"], upstreamProxy: "p:1" }])
      expect(await resolvePolicy(request({ network: { mode: "allowlist", ...network } }), fixed)).toMatchObject({ ok: false });
  });

  it("canonicalizes symlinks through the longest existing prefix", async () => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-policy-"));
    try {
      await mkdir(join(root, "real"));
      await symlink(join(root, "real"), join(root, "link"), process.platform === "win32" ? "junction" : "dir");
      const real = await canonicalPath(join(root, "real"));
      expect(await canonicalPath(join(root, "link", "missing", "file"))).toBe(join(real, "missing", "file"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  describe("secrets file", () => {
    const dataRoot = join(home, ".actspace");
    const secretsPath = homePath(dataRoot, "secrets");

    it("denies reading the secrets file under the Host's dataRoot", async () => {
      const selected = sandboxTemplate("tool", { homeDir: home, platform: "darwin", secretsPath })!;
      expect(selected.denyRead).toContain(secretsPath);
      const resolved = await resolvePolicy(request({ filesystem: { readWrite: [work] } }), selected);
      if (!resolved.ok) throw new Error(resolved.reasons.join());
      expect(resolved.policy.filesystem.denyRead).toContain(secretsPath);
    });

    it("follows a custom dataRoot instead of the user's home", async () => {
      const custom = homePath(resolve("/srv/actspace-data"), "secrets");
      const selected = sandboxTemplate("tool", { homeDir: home, platform: "darwin", secretsPath: custom })!;
      const resolved = await resolvePolicy(request(), selected);
      if (!resolved.ok) throw new Error(resolved.reasons.join());
      expect(resolved.policy.filesystem.denyRead).toContain(resolve("/srv/actspace-data/secrets.json"));
      expect(resolved.policy.filesystem.denyRead).not.toContain(secretsPath);
    });

    it("rejects a writable root that contains the secrets file", async () => {
      const selected = sandboxTemplate("tool", { homeDir: home, platform: "darwin", secretsPath })!;
      for (const root of [dataRoot, home, secretsPath]) {
        const resolved = await resolvePolicy(request({ filesystem: { readWrite: [root, scratch] } }), selected);
        expect(resolved).toEqual({ ok: false, reasons: expect.arrayContaining([`Writable path ${root} overlaps denied read path ${secretsPath}.`]) });
      }
    });

    it("leaves the template unchanged when the Host gives no secrets path", () => {
      expect(sandboxTemplate("tool", { homeDir: home, platform: "darwin" })!.denyRead.some(path => path.endsWith("secrets.json"))).toBe(false);
    });
  });
});
