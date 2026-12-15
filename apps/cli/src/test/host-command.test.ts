import { mkdtemp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initSeedHome } from "../runtime-v2/seed-home";

let base: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "host-init-"));
  await mkdir(join(base, "home"), { recursive: true });
  vi.stubEnv("HOME", join(base, "home"));
  vi.stubEnv("USERPROFILE", join(base, "home"));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(base, { recursive: true, force: true }); });

describe("host init", () => {
  it("writes the seed configuration and creates ~/workspace, which is not the home directory", async () => {
    const configPath = join(base, "actspace", "host.json");
    await initSeedHome(configPath);
    const config = JSON.parse(await readFile(configPath, "utf8")) as { workspaces: { path: string }[]; providers: unknown[]; allowedOrigins: string[] };
    expect(config.workspaces[0]!.path).toBe(join(base, "home", "workspace"));
    expect((await stat(config.workspaces[0]!.path)).isDirectory()).toBe(true);
    expect(config).not.toHaveProperty("providers");
    expect(config.allowedOrigins).toEqual([]);
    expect(config).toMatchObject({ listen: { address: "127.0.0.1", port: 4317 } });
    await expect(initSeedHome(configPath)).rejects.toThrow(/EEXIST/);
  });
});
