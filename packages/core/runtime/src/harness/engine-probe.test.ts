import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectEngine } from "@actspace/engine-driver";
import { expect, it, vi } from "vitest";
import { engineProbe } from "./engine-probe.js";

it.each(["codex", "claude-code"] as const)("separates missing, signed-out and ready %s CLIs", async engine => {
  const detect = vi.fn().mockResolvedValueOnce({available:false}).mockResolvedValue({available:true,command:"fixture"});
  const login = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const probe = engineProbe({detect},login);
  expect(await probe(engine)).toBe(false);
  expect(login).not.toHaveBeenCalled();
  expect(await probe(engine)).toBe(false);
  expect(await Promise.all([probe(engine),probe(engine)])).toEqual([true,true]);
  expect(login).toHaveBeenCalledTimes(2);
});

it.skipIf(process.platform === "win32").each(["codex", "claude-code"] as const)("runs only the local version and status commands for %s", async engine => {
  const dir = await mkdtemp(join(tmpdir(), "engine-probe-"));
  const cli = join(dir, engine === "codex" ? "codex" : "claude");
  const probe = engineProbe({ detect: id => detectEngine(id, { env: { PATH: dir } }) });
  const install = (ready: boolean) => writeFile(cli, `#!/bin/sh
case "$*" in
  --version) echo "fixture 1.0" ;;
  "login status") exit ${ready ? 0 : 1} ;;
  "auth status --json") echo '{"loggedIn":${ready}}' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  try {
    expect(await probe(engine)).toBe(false);
    await install(false);
    expect(await probe(engine)).toBe(false);
    await install(true);
    expect(await probe(engine)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
