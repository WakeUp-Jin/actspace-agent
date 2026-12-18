import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDesktopUvPath } from "../evaluation-resources";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function executable(path: string): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "");
  await chmod(path, 0o755);
  return path;
}

describe.skipIf(process.platform === "win32")("resolveDesktopUvPath", () => {
  const repoCopy = (repoRoot: string) => join(repoRoot, "dist", "evaluation", "uv", `${process.platform}-${process.arch}`, "uv");

  it("uses the shipped binary when packaged", async () => {
    const root = await mkdtemp(join(tmpdir(), "desktop-uv-")); dirs.push(root);
    const shipped = await executable(join(root, "resources", "app", "evaluation", "bin", "uv"));
    const override = await executable(join(root, "override", "uv"));
    const repoRoot = join(root, "repo");
    await executable(repoCopy(repoRoot));
    expect(resolveDesktopUvPath({ packaged: true, resourcesPath: join(root, "resources"), repoRoot, env: { ACTSPACE_UV_PATH: override } })).toBe(shipped);
  });

  it("returns undefined when a packaged app has no shipped binary, whatever else exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "desktop-uv-")); dirs.push(root);
    const override = await executable(join(root, "override", "uv"));
    const repoRoot = join(root, "repo");
    await executable(repoCopy(repoRoot));
    expect(resolveDesktopUvPath({ packaged: true, resourcesPath: join(root, "resources"), repoRoot, env: { ACTSPACE_UV_PATH: override, PATH: join(root, "override") } })).toBeUndefined();
  });

  it("prefers ACTSPACE_UV_PATH in development", async () => {
    const root = await mkdtemp(join(tmpdir(), "desktop-uv-")); dirs.push(root);
    const override = await executable(join(root, "override", "uv"));
    const repoRoot = join(root, "repo");
    await executable(repoCopy(repoRoot));
    expect(resolveDesktopUvPath({ packaged: false, resourcesPath: join(root, "resources"), repoRoot, env: { ACTSPACE_UV_PATH: override } })).toBe(override);
  });

  it("falls back to the repo copy in development", async () => {
    const root = await mkdtemp(join(tmpdir(), "desktop-uv-")); dirs.push(root);
    const repoRoot = join(root, "repo");
    const fetched = await executable(repoCopy(repoRoot));
    const input = { packaged: false, resourcesPath: join(root, "resources"), repoRoot };
    expect(resolveDesktopUvPath({ ...input, env: {} })).toBe(fetched);
    expect(resolveDesktopUvPath({ ...input, env: { ACTSPACE_UV_PATH: join(root, "missing") } })).toBe(fetched);
  });

  it("returns undefined when nothing exists and never looks on PATH", async () => {
    const root = await mkdtemp(join(tmpdir(), "desktop-uv-")); dirs.push(root);
    const onPath = await executable(join(root, "bin", "uv"));
    expect(resolveDesktopUvPath({ packaged: false, resourcesPath: join(root, "resources"), repoRoot: join(root, "repo"), env: { PATH: join(onPath, "..") } })).toBeUndefined();
  });
});
