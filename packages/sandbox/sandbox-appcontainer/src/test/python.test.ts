import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { stagePython } from "../python.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "actspace-python-test-"));
  roots.push(root);
  const source = join(root, "内置 Python");
  const base = join(root, "stage");
  const shim = join(source, "shim", "actspace-python.cmd");
  const manifest = join(source, "runtime.json");
  await mkdir(base);
  await mkdir(join(source, "shim"), { recursive: true });
  await mkdir(join(source, "Lib", "encodings"), { recursive: true });
  await writeFile(manifest, JSON.stringify({ target: "win-x64", executable: "python.exe", shimDirectory: "shim" }));
  await writeFile(shim, "shim");
  await writeFile(join(source, "python.exe"), "python");
  await writeFile(join(source, "Lib", "encodings", "__init__.py"), "encodings");
  const fs = { read: { mode: "all" as const }, readWrite: [], denyRead: [], denyWrite: [] };
  return { source, base, shim, manifest, fs };
}

it("copies the bundled interpreter without adjacent files, other shims or extension directories", async () => {
  const { source, base, shim, fs } = await fixture();
  await writeFile(join(source, "shim", "other.cmd"), "ignored");
  await writeFile(join(source, "config.txt"), "ignored");
  await mkdir(join(source, "extension"));
  await stagePython(shim, base, fs);
  const copy = join(base, "python");
  expect(await readFile(join(copy, "shim", "actspace-python.cmd"), "utf8")).toBe("shim");
  for (const file of ["shim/other.cmd", "config.txt", "extension"]) expect(existsSync(join(copy, file))).toBe(false);
});

it("rejects a different shim, a restricted source or an incomplete runtime", async () => {
  const { source, base, shim, fs } = await fixture();
  await expect(stagePython(join(source, "python.exe"), base, fs)).rejects.toThrow(/shim/);
  await expect(stagePython(shim, base, { ...fs, denyRead: [source] })).rejects.toThrow(/restricted/);
  await expect(stagePython(shim, base, { ...fs, denyWrite: [shim] })).rejects.toThrow(/restricted/);
  expect(existsSync(join(base, "python"))).toBe(false);
  await rm(join(source, "python.exe"));
  await expect(stagePython(shim, base, fs)).rejects.toThrow(/Incomplete/);
});

it("rejects a manifest for a different platform", async () => {
  const { base, shim, manifest, fs } = await fixture();
  await writeFile(manifest, JSON.stringify({ target: "darwin-arm64" }));
  await expect(stagePython(shim, base, fs)).rejects.toThrow(/manifest/);
});

it.each(["file", "directory"])("rejects linked library entries (%s)", async kind => {
  const { source, base, shim, fs } = await fixture();
  const entry = join(source, "Lib", "linked");
  if (kind === "file") await link(shim, entry);
  else await symlink(join(source, "shim"), entry, "junction");
  await expect(stagePython(shim, base, fs)).rejects.toThrow(/links/);
});
