import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

it.skipIf(process.platform === "win32")("uses the selected NVM Node for both Codex detection and local login status", () => checkNvmProbe("codex"));
it.skipIf(process.platform === "win32")("uses the selected NVM Node for Claude Code detection and local login status", () => checkNvmProbe("claude-code"));

async function checkNvmProbe(engine: "codex" | "claude-code") {
  const home = await mkdtemp(join(tmpdir(), "engine-probe-nvm-"));
  try {
    const bin = join(home, ".nvm/versions/node/v22.0.0/bin");
    await mkdir(bin, { recursive: true });
    await symlink(process.execPath, join(bin, "node"));
    await writeFile(join(bin, engine === "codex" ? "codex" : "claude"), `#!/usr/bin/env node
const command = process.argv.slice(2).join(" ");
if (command === "--version") process.exit(0);
if (command !== "${engine === "codex" ? "login status" : "auth status --json"}") process.exit(1);
console.log(JSON.stringify({ loggedIn: true }));
`, { mode: 0o700 });
    const shell = join(home, "shell");
    await writeFile(shell, '#!/bin/sh\necho "$PATH"\n', { mode: 0o700 });
    vi.stubEnv("SHELL", shell);
    vi.stubEnv("HOME", home);
    vi.stubEnv("NVM_DIR", undefined);
    vi.stubEnv("PATH", home);
    expect(await engineProbe()(engine)).toBe(true);
    expect(process.env.PATH).toBe(home);
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}

it("does not reuse a pending login check for a different executable", async () => {
  const detect = vi.fn().mockResolvedValueOnce({ available: true, command: "/old/cli" })
    .mockResolvedValueOnce({ available: true, command: "/new/cli" });
  let finish!: (ready: boolean) => void;
  const login = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(true);
  const probe = engineProbe({ detect }, login);
  const old = probe("codex");
  await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
  expect(await probe("codex")).toBe(true);
  finish(false);
  expect(await old).toBe(false);
});
