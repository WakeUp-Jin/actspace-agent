import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HostWritableRoots } from "@actspace/tool-runtime";
import { createShellScratch } from "../startup/shell-scratch.js";

it("shares scratch across shell plugins and forks until the last lease ends", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ActSpace 临时 "));
  try {
    const { value, dispose } = createShellScratch(tmp);
    const roots = new HostWritableRoots();
    const releaseBash = roots.acquire(value.root);
    const releasePowerShell = roots.acquire(value.root);
    const child = value.share("child", "parent");
    const grandchild = value.share("grandchild", "child");
    const path = value.directory("parent");
    expect(value.directory("grandchild")).toBe(path);
    releaseBash();
    releaseBash();
    expect(roots.has(path)).toBe(true);
    expect(roots.has(path, "delete")).toBe(false);
    child();
    expect(value.directory("child")).not.toBe(path);
    grandchild();
    expect(() => value.directory("../escape")).toThrow();
    releasePowerShell();
    expect(roots.has(path)).toBe(false);
    await dispose();
    expect(existsSync(value.root)).toBe(false);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
