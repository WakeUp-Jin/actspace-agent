import { it, expect, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectEngineCapabilities } from "../index.js";

it.each(["claude-code", "codex"] as const)(
  "checks installation and login separately for %s without leaking CLI output",
  async (engine) => {
    const root = await mkdtemp(join(tmpdir(), "engine-status-"));
    const env = { HOME: root, PATH: root };
    const engineRunnable = vi.fn(async () => false);
    const detect = () => detectEngineCapabilities(engine, { env, engineRunnable });
    try {
      expect(await detect()).toMatchObject({ available: false, runnable: false, approvals: false, memberTools: [] });
      const command = join(root, engine === "codex" ? "codex" : "claude");
      expect(engineRunnable).not.toHaveBeenCalled();
      await writeFile(command, '#!/bin/sh\n[ "$*" = "--version" ] || exit 2\necho private-output\n', { mode: 0o700 });
      const offline = await detect();
      expect(offline).toMatchObject({ available: true, runnable: false, approvals: false, memberTools: [] });
      expect(JSON.stringify(offline)).not.toContain("private-output");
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
      await rm(root, { recursive: true, force: true });
    }
  },
);
