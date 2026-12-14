import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertWorkspacesUsableInSandbox, findWorkspaceSandboxConflicts } from "../node-ports/workspace-sandbox.js";

let base: string;
let home: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "workspace-sandbox-")));
  home = join(base, "home");
  await mkdir(home, { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(base, { recursive: true, force: true }); });

const config = (...paths: string[]) => ({ dataRoot: join(home, ".actspace"), workspaces: paths.map((path, index) => ({ id: index === 0 ? "main" : `w${index}`, path })) });

describe("workspaces and the sandbox's unreadable paths", () => {
  it("reports a workspace that is the home directory, with the paths it overlaps", async () => {
    const conflicts = await findWorkspaceSandboxConflicts(config(home));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ workspaceId: "main", workspacePath: home });
    expect(conflicts[0]!.deniedPaths).toContain(join(home, ".ssh"));
    expect(conflicts[0]!.deniedPaths).toContain(join(home, ".actspace", "secrets.json"));
  });

  it("reports a workspace inside an unreadable path, and one that contains the secrets file", async () => {
    expect((await findWorkspaceSandboxConflicts(config(join(home, ".ssh", "project")))).map(item => item.workspaceId)).toEqual(["main"]);
    expect((await findWorkspaceSandboxConflicts(config(join(home, ".actspace")))).map(item => item.workspaceId)).toEqual(["main"]);
  });

  it("follows symbolic links the way the sandbox policy does", async () => {
    await symlink(home, join(base, "alias"), "junction");
    expect((await findWorkspaceSandboxConflicts(config(join(base, "alias")))).map(item => item.workspaceId)).toEqual(["main"]);
  });

  it("accepts a dedicated directory under the home directory, even before it exists", async () => {
    expect(await findWorkspaceSandboxConflicts(config(join(home, "workspace")))).toEqual([]);
    await mkdir(join(home, "workspace"));
    await expect(assertWorkspacesUsableInSandbox(config(join(home, "workspace")))).resolves.toBeUndefined();
  });

  it("checks every configured workspace", async () => {
    const conflicts = await findWorkspaceSandboxConflicts(config(join(home, "workspace"), home));
    expect(conflicts.map(item => item.workspaceId)).toEqual(["w1"]);
  });

  it("fails startup with the workspace, the overlapping paths and what to change", async () => {
    const error = await assertWorkspacesUsableInSandbox(config(home), { configPath: "/etc/actspace/host.json" }).then(() => undefined, caught => caught as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain(`Workspace "main" (${home})`);
    expect(error!.message).toContain(join(home, ".1password"));
    expect(error!.message).toContain("more");
    expect(error!.message).toContain("`workspaces` in /etc/actspace/host.json");
    expect(error!.message).toContain("~/workspace");
  });
});
