import { it, expect, vi } from "vitest";
import { copyFile, mkdir, mkdtemp, realpath, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createEngineDetector, detectEngine, detectEngineCapabilities } from "../index.js";

// Windows 在 --version 返回后仍可能短暂占用刚执行的 .exe。只在清理时有限重试，持续占用仍须报错。
function removeFixture(root: string) {
  return rm(root, { recursive: true, force: true, maxRetries: process.platform === "win32" ? 4 : 0 });
}

async function installFakeEngine(root: string, name: string) {
  if (process.platform === "win32") {
    const command = join(root, name + ".exe");
    await copyFile(process.execPath, command);
    return command;
  }
  const command = join(root, name);
  await writeFile(command, '#!/bin/sh\n[ "$*" = "--version" ] || exit 2\necho private-output\n', { mode: 0o700 });
  return command;
}

it.each(["claude-code", "codex"] as const)(
  "checks installation and login separately for %s without leaking CLI output",
  async (engine) => {
    const root = await mkdtemp(join(tmpdir(), "engine-status-"));
    const env = { HOME: root, PATH: root };
    const engineRunnable = vi.fn(async () => false);
    const detect = () => detectEngineCapabilities(engine, { env, engineRunnable });
    try {
      expect(await detect()).toMatchObject({ available: false, runnable: false, approvals: false, memberTools: [] });
      expect(engineRunnable).not.toHaveBeenCalled();
      await installFakeEngine(root, engine === "codex" ? "codex" : "claude");
      const offline = await detect();
      expect(offline).toMatchObject({ available: true, runnable: false, approvals: false, memberTools: [] });
      expect(JSON.stringify(offline)).not.toContain("private-output");
      expect(JSON.stringify(offline)).not.toContain(process.version);
      expect(engineRunnable).toHaveBeenCalledWith(engine);
      engineRunnable.mockResolvedValue(true);
      expect(await detect()).toEqual({
        available: true,
        runnable: true,
        approvals: true,
        memberTools: [],
        reason: undefined,
      });
    } finally {
      await removeFixture(root);
    }
  },
);

// The detector reports the real path. Where the temp directory is given in 8.3 short form (GitHub's Windows runners), only the real path matches.
it.runIf(process.platform === "win32")("uses Windows Path and PathExt consistently in lookups and cache keys", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "engine-path-")));
  try {
    const command = await installFakeEngine(root, "claude");
    const detector = createEngineDetector();
    const detect = (Path: string, PathExt: string) => detector.detect("claude-code", { env: { Path, PathExt } });
    expect(await detect(join(root, "missing"), ".EXE")).toMatchObject({ available: false });
    expect(await detect(root, ".EXE")).toEqual({ available: true, command });
    expect(await detect(root, ".COM")).toMatchObject({ available: false });
  } finally {
    await removeFixture(root);
  }
});

it.runIf(process.platform === "win32")("skips an unusable Windows command shim and checks later native binaries", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "engine-shim-")));
  try {
    await writeFile(join(root, "codex.cmd"), "@echo off\r\necho shim\r\n");
    const detect = (PATH: string) => detectEngine("codex", { env: { PATH, PATHEXT: ".CMD;.EXE" } });
    expect(await detect(root)).toMatchObject({ available: false });
    const bin = join(root, "native");
    await mkdir(bin);
    const command = await installFakeEngine(bin, "codex");
    expect(await detect([root, bin].join(";"))).toEqual({ available: true, command });
  } finally {
    await removeFixture(root);
  }
});
