import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import { desktopFallbackWorkspace, resolveAppDataRoots, resolveRepoRoot } from "../app-paths";

const root = resolve("/");
const home = join(root, "Users", "me");
const repoRoot = join(home, "projects", "actspace-agent");
const dataRoot = join(home, ".actspace");
const desktopRoot = join(home, "Library", "Application Support", "ActSpace");
const downloads = join(home, "Downloads");

function makePackageReader(packages: Record<string, unknown>) {
  return async (path: string) => {
    const value = packages[path];
    if (value === undefined) throw new Error(`missing ${path}`);
    return JSON.stringify(value);
  };
}

describe("desktopFallbackWorkspace", () => {
  it("keeps a usable Documents path including redirected folders", () => {
    const redirected = join(home, "同步 目录", "文档");
    expect(desktopFallbackWorkspace(dataRoot, () => redirected)).toBe(join(redirected, "ActSpace", "default-workspace"));
  });
  it("uses the Host's sibling default if Documents is unavailable or not absolute", () => {
    expect(desktopFallbackWorkspace(dataRoot, () => { throw new Error("Failed to get 'documents' path"); })).toBe(join(home, ".actspace-workspace"));
    expect(desktopFallbackWorkspace(join(home, "数据 目录"), () => "")).toBe(join(home, ".数据 目录-workspace"));
  });
});

describe("resolveRepoRoot", () => {
  it("walks up to the actspace repo root in development", async () => {
    const result = await resolveRepoRoot({
      dataRoot,
      desktopRoot,
      defaultWorkspaceRoot: downloads,
      cwd: join(repoRoot, "apps", "desktop"),
      env: {},
      readText: makePackageReader({
        [join(repoRoot, "package.json")]: { name: "actspace" },
      }),
    });

    expect(result).toBe(repoRoot);
  });

  it("returns null when an installed app starts outside the repo", async () => {
    const result = await resolveRepoRoot({
      dataRoot,
      desktopRoot,
      defaultWorkspaceRoot: downloads,
      cwd: root,
      env: {},
      readText: makePackageReader({}),
    });

    expect(result).toBeNull();
  });
});

describe("resolveAppDataRoots", () => {
  it("keeps development logs in the repo logs directory", async () => {
    const roots = await resolveAppDataRoots({
      dataRoot,
      desktopRoot,
      defaultWorkspaceRoot: downloads,
      cwd: join(repoRoot, "apps", "desktop"),
      env: {},
      readText: makePackageReader({
        [join(repoRoot, "package.json")]: { name: "actspace" },
      }),
    });

    expect(roots.logRoot).toBe(join(repoRoot, "logs"));
    expect(roots.workspaceRoot).toBe(repoRoot);
  });

  it("puts product data under the home directory and keeps the desktop directory separate", async () => {
    const roots = await resolveAppDataRoots({ dataRoot, desktopRoot, defaultWorkspaceRoot: downloads, cwd: root, env: {}, readText: makePackageReader({}) });

    expect(roots.dataRoot).toBe(dataRoot);
    expect(roots.desktopRoot).toBe(desktopRoot);
    expect(roots.sessionRoot).toBe(join(dataRoot, "sessions"));
    expect(roots.tmpRoot).toBe(join(dataRoot, "tmp"));
  });

  it("falls back to desktop-directory logs and Downloads workspace when no repo is found", async () => {
    const roots = await resolveAppDataRoots({
      dataRoot,
      desktopRoot,
      defaultWorkspaceRoot: downloads,
      cwd: root,
      env: {},
      readText: makePackageReader({}),
    });

    expect(roots.logRoot).toBe(join(desktopRoot, "logs"));
    expect(roots.workspaceRoot).toBe(downloads);
    expect(roots.logRoot).not.toBe(join(root, "logs"));
    expect(roots.workspaceRoot).not.toBe(root);
  });

  it("uses an explicit workspace root while still keeping installed logs in the desktop directory", async () => {
    const workspaceRoot = join(home, "workspace");
    const roots = await resolveAppDataRoots({
      dataRoot,
      desktopRoot,
      defaultWorkspaceRoot: downloads,
      cwd: root,
      env: { ACTSPACE_WORKSPACE_ROOT: workspaceRoot },
      readText: makePackageReader({}),
    });

    expect(roots.logRoot).toBe(join(desktopRoot, "logs"));
    expect(roots.workspaceRoot).toBe(workspaceRoot);
  });
});
