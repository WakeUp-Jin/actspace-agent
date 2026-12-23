import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { createEngineDetector, detectEngine, listModels, startEngine } from "../index.js";

const test = it.skipIf(process.platform === "win32");

async function desktop() {
  const home = await mkdtemp(join(tmpdir(), "engine desktop-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  const bin = join(home, "bin");
  await mkdir(bin);
  const shell = join(home, "login-shell");
  await writeFile(shell, '#!/bin/sh\necho "$PATH"\n', { mode: 0o700 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("SHELL", shell);
  vi.stubEnv("PATH", bin);
  vi.stubEnv("NVM_DIR", undefined);
  const nvm = join(home, ".nvm");
  async function install(version: string, root = nvm, name: "codex" | "claude" = "codex") {
    const dir = join(root, "versions/node", version, "bin");
    await mkdir(dir, { recursive: true });
    await symlink(process.execPath, join(dir, "node"));
    const command = join(dir, name);
    const fake = fileURLToPath(new URL(`./fixtures/fake-${name}.mjs`, import.meta.url));
    await symlink(fake, command);
    return command;
  }
  return { home, bin, nvm, install };
}

test("falls back from a broken desktop CLI to the newest working Codex under the default NVM major", async () => {
  const { bin, nvm, home, install } = await desktop();
  await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  await mkdir(join(nvm, "alias"), { recursive: true });
  await writeFile(join(nvm, "alias/default"), "22\n");
  await install("v24.1.0");
  await install("v22.9.0");
  const command = await install("v22.23.4");
  expect(await detectEngine("codex")).toEqual({ available: true, command });
  expect((await listModels("codex")).length).toBeGreaterThan(0);
  const driver = await startEngine("codex", { command, cwd: home, permission: "ask" });
  try { expect(driver.externalId).toBe("fake-thread"); } finally { await driver.close(); }
  expect(process.env.PATH).toBe(bin);
});

test("prefers a working PATH, isolates injected environments and never mistakes Codex for Claude", async () => {
  const { home, bin, install } = await desktop();
  await install("v22.1.0");
  expect((await detectEngine("codex", { env: { HOME: home, PATH: bin } })).available).toBe(false);
  expect((await detectEngine("claude-code")).available).toBe(false);
  await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  expect((await detectEngine("codex")).command).toBe(await realpath(join(bin, "codex")));
});

test("honors a custom NVM_DIR, skips unusable installations and isolates detector caches", async () => {
  const { home, install } = await desktop();
  const detect = createEngineDetector();
  expect((await detect.detect("codex")).available).toBe(false);
  const root = join(home, "custom nvm");
  vi.stubEnv("NVM_DIR", root);
  const broken = join(root, "versions/node/v24.0.0/bin");
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const command = await install("v22.1.0", root);
  expect(await detect.detect("codex")).toEqual({ available: true, command });
});

test("prefers PATH, then the native Claude installation before NVM, without extending injected PATHs", async () => {
  const { home, bin, nvm, install } = await desktop();
  await install("v22.1.0", nvm, "claude");
  const local = join(home, ".local/bin");
  await mkdir(local, { recursive: true });
  const target = join(home, "claude-native");
  await writeFile(target, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await symlink(target, join(local, "claude"));
  expect((await detectEngine("claude-code", { env: { HOME: home, PATH: bin } })).available).toBe(false);
  expect((await detectEngine("claude-code")).command).toBe(await realpath(target));
  const cli = join(bin, "claude");
  await writeFile(cli, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  expect((await detectEngine("claude-code")).command).toBe(await realpath(cli));
});

test("falls back from broken native Claude to the NVM launcher for detection, models and startup", async () => {
  const { home, bin, install } = await desktop();
  const local = join(home, ".local/bin");
  await mkdir(local, { recursive: true });
  await writeFile(join(local, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const root = join(home, "custom nvm");
  vi.stubEnv("NVM_DIR", root);
  const command = await install("v22.1.0", root, "claude");
  expect(await detectEngine("claude-code")).toEqual({ available: true, command });
  expect((await listModels("claude-code")).map(model => model.id)).toContain("opus");
  const driver = await startEngine("claude-code", { command, cwd: home, permission: "ask" });
  try { expect(driver.externalId).toBeTruthy(); } finally { await driver.close(); }
  expect(process.env.PATH).toBe(bin);
});
