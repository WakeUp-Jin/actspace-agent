import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { it, expect, vi } from "vitest";
import { createWorkspaceService } from "../plugin.js";
import { manifest } from "../manifest.js";
import { HOST_LIMITS } from "@actspace/shared/host-protocol";
import { Transfers, readTextChunk } from "../transfers.js";
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const owner = (connectionId: string) => ({ connectionId, deviceId: "d", onClose: vi.fn(), afterReply: vi.fn() });
it("registers the workspace and review methods together and rejects unregistered roots", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "workspace-"));
  const workspaceRoot = join(dataRoot, "workspace");
  const remove = vi.fn(),
    add = vi.fn(() => remove);
  const service = createWorkspaceService(
    { add, publish: vi.fn() },
    { roots: { dataRoot, workspaceRoot, defaultWorkspaceRoot: workspaceRoot }, listSessions: async () => [] },
  );
  try {
    expect(manifest.behaviors[0].entryId).toBe("workspace");
    expect(add).toHaveBeenCalledTimes(26);
    expect(await service.registered(workspaceRoot)).toBe(true);
    expect(await service.registered(dataRoot)).toBe(false);
    await expect(service.prepare({ workspaceRoot: dataRoot })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    const prepared = await service.prepare({});
    expect(prepared.workspaceRoot).toContain("workspace");
    await prepared.rollback();
  } finally {
    service.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  }
  expect(remove).toHaveBeenCalledTimes(26);
});
it("checks the whole file, then commits six verified chunks atomically for one connection only", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "markdown-"));
  const a = owner("a"),
    b = owner("b"),
    writes = new Transfers();
  const target = { workspaceRoot, relativePath: "a.md" },
    path = join(workspaceRoot, "a.md");
  const data = Buffer.alloc(HOST_LIMITS.chunkBytes * 6, 65);
  const begin = { ...target, size: data.length, sha256: digest(data) };
  try {
    await writeFile(path, "before");
    await writeFile(join(workspaceRoot, "b.md"), "else");
    const { writeId } = await writes.begin(begin, a);
    const chunk = data.subarray(0, HOST_LIMITS.chunkBytes);
    const input = { writeId, data: chunk.toString("base64"), sha256: digest(chunk), offset: 0 };
    expect(() => writes.chunk(input, b)).toThrow(/Unknown/);
    expect(() => writes.chunk({ ...input, sha256: "wrong" }, a)).toThrow(/Invalid/);
    for (let i = 0; i < 6; i++)
      expect(writes.chunk({ ...input, offset: i * chunk.length }, a).offset).toBe((i + 1) * chunk.length);
    expect(await readFile(path, "utf8")).toBe("before");
    await expect(writes.save({ ...target, relativePath: "b.md", writeId }, a)).rejects.toThrow(/different/);
    expect(await writes.save({ ...target, writeId }, a)).toMatchObject({ ok: true, size: data.length });
    expect(digest(await readFile(path))).toBe(begin.sha256);
    expect(await readTextChunk(workspaceRoot, { ...target, offset: 0, length: 2 })).toMatchObject({
      size: data.length,
      data: "QUE=",
    });
    const next = await writes.begin(begin, a);
    a.onClose.mock.calls[0][0]();
    expect(() => writes.abort(next.writeId, a)).toThrow(/Unknown/);
    await writeFile(path, Buffer.alloc(HOST_LIMITS.copyTextBytes + 1, 65));
    await expect(readTextChunk(workspaceRoot, { ...target, offset: 0, length: 2 })).rejects.toThrow(/size/);
    await writeFile(path, "ok\0bad");
    await expect(readTextChunk(workspaceRoot, { ...target, offset: 0, length: 2 })).rejects.toThrow(/plain/);
    await symlink(tmpdir(), join(workspaceRoot, "out"), "junction");
    await expect(readTextChunk(workspaceRoot, { relativePath: "out", offset: 0, length: 1 })).rejects.toThrow();
  } finally {
    writes.dispose();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

it("mounts each local domain once, checks paths before registering and unloads every method", async () => {
  const { createCordisRoot } = await import("@actspace/cordis-adapter");
  const { apply } = await import("../plugin.js");
  const { mkdir, realpath } = await import("node:fs/promises");
  const { HOST_METHODS } = await import("@actspace/shared/host-protocol");
  const root = await createCordisRoot();
  const folder = await realpath(await mkdtemp(join(tmpdir(), "workspace-host-")));
  const dataRoot = join(folder, "data"),
    workspaceRoot = join(dataRoot, "workspace"),
    project = join(folder, "project");
  const { BrowserBridgeService } = await import("@actspace/tool-browser");
  const browser = new BrowserBridgeService({dataRoot});
  const readiness = vi.spyOn(browser,"setRuntimeReady");
  const ready = new Set<() => void>();
  const methods = new Map<string, Parameters<import("@actspace/host-methods").Registry["add"]>[2]>();
  const registry: import("@actspace/host-methods").Registry = {
    publish: vi.fn(),
    commitDomain: (_expected, write) => write(),
    onProfileReady: listener => {
      const run = () => listener([]);
      ready.add(run);
      return () => ready.delete(run);
    },
    add: (name, _, run) => {
      if (methods.has(name)) throw new Error(name);
      methods.set(name, run);
      return () => {
        methods.delete(name);
      };
    },
  };
  try {
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(project);
    await symlink(dataRoot, join(folder, "alias"), "junction");
    root.context.provide?.("actspace.host.methods", registry);
    root.context.provide?.("actspace.host.workspace", {
      roots: { dataRoot, workspaceRoot, defaultWorkspaceRoot: workspaceRoot },
      listSessions: async () => [],
      local: { homeDir: folder, browser },
    });
    await root.mount("workspace-test", ({ context }) => {
      apply(context!);
    });
    const names = HOST_METHODS.filter(
      (name) =>
        /^(workspaces|review|browserBridge|engines|skills|pythonRuntime|plugins)\./.test(name) &&
        name !== "plugins.list",
    );
    expect([...methods.keys()].sort()).toEqual([...names].sort());
    const run = (name: string, params = {}) => methods.get(name)!(params, owner("a"));
    expect(readiness).not.toHaveBeenCalled();
    for (const notify of ready) notify();
    expect(readiness).toHaveBeenLastCalledWith(true);
    expect(await run("pythonRuntime.getStatus")).toBeDefined();
    await expect(run("plugins.setBundleEnabled",{bundle:"notes",enabled:true,expectedRevision:"0"}))
      .resolves.toMatchObject({application:"rejected"});
    await expect(run("workspaces.register", { workspaceRoot: join(folder, "alias") })).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
    await expect(run("workspaces.register", { workspaceRoot: folder })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(run("workspaces.register", { workspaceRoot: project })).resolves.toEqual({ workspaceRoot: project });
    await writeFile(join(project, "README.md"), "content");
    expect(await run("workspaces.resolvePath", { workspaceRoot: project, relativePath: "README.md" })).toEqual({
      path: join(project, "README.md"),
    });
    await expect(
      run("workspaces.resolvePath", { workspaceRoot: project, relativePath: "../alias" }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
  } finally {
    await root.dispose();
    await rm(folder, { recursive: true, force: true });
  }
  expect(readiness).toHaveBeenLastCalledWith(false);
  expect(ready.size).toBe(0);
  expect(methods.size).toBe(0);
});

it("authorizes all published roots and rechecks historical, default and registered roots before each operation", async () => {
  const { mkdir, realpath, rename } = await import("node:fs/promises");
  const base = await realpath(await mkdtemp(join(tmpdir(), "workspace-policy-")));
  const dataRoot = join(base, "data"), workspaceRoot = join(dataRoot, "workspace"), second = join(base, "second");
  const privateDir = join(dataRoot, "private"), worktree = join(dataRoot,"worktrees","12345678","repo");
  for (const directory of [workspaceRoot, second, privateDir, worktree]) await mkdir(directory, { recursive: true });
  const methods = new Map();
  const service = createWorkspaceService({
    add(name, _version, run) { methods.set(name,run); return () => methods.delete(name); }, publish() {},
  }, { roots: {dataRoot, workspaceRoot, defaultWorkspaceRoot: workspaceRoot},
    listSessions: async () => [{workspaceRoot:privateDir},{workspaceRoot:worktree},{workspaceRoot:base}] });
  try {
    service.profileReady([{id:"main",path:workspaceRoot},{id:"other",path:second}]);
    expect((await service.prepare({workspaceId:"other"})).workspaceRoot).toBe(second);
    expect((await service.prepare({workspaceId:"main"})).workspaceRoot).toBe(workspaceRoot);
    expect(await service.registered(second)).toBe(true);
    await expect(service.prepare({workspaceId:"other",workspaceRoot})).rejects.toMatchObject({kind:"FORBIDDEN"});
    await methods.get("workspaces.register")({workspaceRoot:second});
    expect(await service.registered(worktree)).toBe(true);
    await writeFile(join(worktree, "a.md"), "content");
    expect(await methods.get("workspaces.resolvePath")({ workspaceRoot: worktree, relativePath: "a.md" }, owner("a"))).toEqual({ path: join(worktree, "a.md") });
    await expect(methods.get("workspaces.resolvePath")({ workspaceRoot: worktree, relativePath: "../../../private" }, owner("a"))).rejects.toMatchObject({ kind: "FORBIDDEN" });
    for (const dir of [workspaceRoot,second]) {
      await rename(dir, dir+"-old");
      await symlink(privateDir, dir, "junction");
    }
    for (const path of [base,privateDir,workspaceRoot,second]) {
      expect(await service.registered(path)).toBe(false);
      const root = {workspaceRoot:path}, file = {...root,relativePath:"a.md"};
      for (const [name,input] of [
        ["readFile",file],["readTextChunk",{...file,offset:0,length:1}],["writeMarkdownFile",{...file,content:"new"}],
        ["getGitContext",root],["createBranch",{...root,branchName:"temp"}],["resolvePath",file],
      ]) await expect(methods.get("workspaces."+name)(input,owner("a"))).rejects.toMatchObject({kind:"FORBIDDEN"});
      expect(await methods.get("review.listBranches")(root)).toMatchObject({ok:false,code:"invalid_workspace"});
      expect(await methods.get("review.getFileContents")({...root,snapshotId:"s",expectedGeneration:0,fileIds:[]})).toMatchObject({ok:false,code:"invalid_workspace"});
      await expect(service.prepare(root)).rejects.toMatchObject({kind:"FORBIDDEN"});
    }
    await expect(readFile(join(privateDir,"a.md"))).rejects.toMatchObject({code:"ENOENT"});
  } finally { service.dispose(); await rm(base,{recursive:true,force:true}); }
});
