import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, SEED_COMMANDS, usage } from "../args";
import { runSeedCommand, type SeedCommandIo } from "../runtime-v2/seed-command";
import {
  connectionAddress, defaultHostConfigPath, defaultWorkspacePath, isPrivateAddress, publicAddressWarning, seedHostConfig,
} from "../runtime-v2/seed-home";
async function projection(root: string) {
  const { ServiceSettings, modelConfig } = await import("@actspace/agent-host");
  const store = await ServiceSettings.readOnly(root);
  try { return modelConfig(store.current); } finally { await store.dispose(); }
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function home(): Promise<string> { const root = await mkdtemp(join(tmpdir(), "seed-cli-")); roots.push(root); return root; }

function io(root: string, overrides: Partial<SeedCommandIo> & { stdin?: string } = {}) {
  const out: string[] = [];
  const target: SeedCommandIo = { stdout: text => { out.push(text); }, stderr: text => { out.push(text); }, readStdin: async () => overrides.stdin ?? "", env: { ACTSPACE_HOME: root, ...overrides.env }, loadHost: () => import("@actspace/agent-host"), ...(overrides.route ? { route: overrides.route } : {}) };
  return { target, text: () => out.join("") };
}

describe("seed home", () => {
  it("uses a loopback default and a separate systemd seed with ~/workspace, never the home directory itself", async () => {
    const root = await home();
    expect(defaultHostConfigPath({ ACTSPACE_HOME: root })).toBe(join(root, "host.json"));
    expect(seedHostConfig({ workspace: "/srv", server: true })).toMatchObject({ dataRoot: ".", allowedOrigins: ["*"], listen: { address: "0.0.0.0", port: 4317 }, workspaces: [{ path: "/srv" }], hand: { permissionCeiling: "default" } });
    expect(seedHostConfig()).toMatchObject({ allowedOrigins: [], listen: { address: "127.0.0.1", port: 4317 } });
    expect(seedHostConfig()).not.toHaveProperty("defaultModel");
    expect(defaultWorkspacePath()).toBe(join(homedir(), "workspace"));
    expect(seedHostConfig()).toMatchObject({ workspaces: [{ id: "main", path: join(homedir(), "workspace") }] });
    expect((seedHostConfig() as { workspaces: { path: string }[] }).workspaces[0]!.path).not.toBe(homedir());
  });

  it("ignores environment credentials and the old env file", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    await writeFile(join(root, "env"), "P_API_KEY=ignored");
    const args = ["model", "add", "--provider", "p", "--type", "openai-completions", "--base-url", "https://x.test", "--model", "m"];
    await expect(runSeedCommand(args, io(root, { env: { P_API_KEY: "ignored" } }).target)).rejects.toThrow("No key for p");
    await expect(runSeedCommand([...args, "--key-env", "P_API_KEY"], io(root).target)).rejects.toThrow("Unexpected");
    await expect(stat(join(root, "secrets.json"))).rejects.toThrow();
  });
  it("tells private from public addresses and warns about the public ones", () => {
    for (const address of ["192.168.1.20", "10.0.0.5", "172.16.3.1", "172.31.0.1", "100.64.1.1", "127.0.0.1", "169.254.1.1", "fd00::1", "fe80::1", "::1", "box.local"]) expect(isPrivateAddress(address), address).toBe(true);
    for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "example.com"]) expect(isPrivateAddress(address), address).toBe(false);
    expect(publicAddressWarning("192.168.1.20")).toBeUndefined();
    expect(publicAddressWarning("8.8.8.8")).toContain("plain ws://");
  });

  it("picks the connection address: --address, a specific listen address, or the default route", async () => {
    const route = async () => "192.168.1.20";
    expect(await connectionAddress({ explicit: "203.0.113.7", listen: "0.0.0.0", route })).toEqual({ address: "203.0.113.7", reachable: true });
    expect(await connectionAddress({ listen: "10.1.2.3", route })).toEqual({ address: "10.1.2.3", reachable: true });
    expect(await connectionAddress({ listen: "0.0.0.0", route })).toEqual({ address: "192.168.1.20", reachable: true });
    expect(await connectionAddress({ listen: "127.0.0.1", route })).toEqual({ address: "127.0.0.1", reachable: false });
    await expect(connectionAddress({ listen: "0.0.0.0", route: async () => undefined })).rejects.toThrow("--address");
  });
});

describe("server commands", () => {
  it("is announced in the usage and dispatched before the run command parses", () => {
    expect([...SEED_COMMANDS]).toEqual(["pair", "status", "devices", "revoke", "model"]);
    expect(usage()).toContain("actspace-agent pair [--address <IP>]");
    expect(() => parseCliArgs(["pair"])).toThrow("Unknown command");
  });

  it("prints a connection code from the running server and warns about a public address", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify({ ...seedHostConfig({ workspace: root, server: true }) }));
    const { HostAdmin } = await import("@actspace/agent-host");
    const requests: string[] = [];
    const admin = new HostAdmin(root, async request => { requests.push(request.command); return request.command === "pair" ? { code: "K7QDM2XP", expiresAt: Date.now() + 600_000 } : { revoked: true }; });
    await admin.open(); admin.start();
    try {
      const lan = io(root, { route: async () => "192.168.1.20" });
      expect(await runSeedCommand(["pair"], lan.target)).toBe(0);
      expect(lan.text()).toContain("actspace://192.168.1.20:4317/K7QD-M2XP");
      expect(lan.text()).not.toContain("Warning");
      const cloud = io(root);
      expect(await runSeedCommand(["pair", "--address", "203.0.113.7"], cloud.target)).toBe(0);
      expect(cloud.text()).toContain("actspace://203.0.113.7:4317/K7QD-M2XP");
      expect(cloud.text()).toContain("Warning: 203.0.113.7 looks like a public address");
      const revoke = io(root);
      expect(await runSeedCommand(["revoke", "device-1"], revoke.target)).toBe(0);
      expect(revoke.text()).toContain("Revoked device-1");
      expect(requests).toEqual(["pair", "pair", "revoke"]);
    } finally { await admin.close(); }
  }, 30_000);

  it("says the server is not running when nothing answers", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    await expect(runSeedCommand(["devices"], io(root).target)).rejects.toThrow("not running");
    await expect(runSeedCommand(["status"], io(await home()).target)).rejects.toThrow("No server configuration");
  });

  it("adds a model: config, key file, default model, and the hand becomes an agent", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    const added = io(root, { stdin: "sk-test\n" });
    expect(await runSeedCommand(["model", "add", "--provider", "deepseek", "--type", "openai-completions", "--base-url", "https://api.deepseek.com", "--model", "deepseek-chat", "--key-stdin"], added.target)).toBe(0);
    const config = await projection(root);
    expect(config.providers).toEqual([{ id: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com", models: ["deepseek-chat"] }]);
    expect(config.defaultModel).toBe("deepseek/deepseek-chat");
    expect(added.text()).not.toContain("sk-test");
    expect((await stat(join(root, "secrets.json"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(root, "service-settings.json"), "utf8")).not.toContain("sk-test");
    expect(await readFile(join(root, "host.json"), "utf8")).not.toContain("providers");
    const more = io(root);
    await runSeedCommand(["model", "add", "--provider", "deepseek", "--type", "openai-completions", "--base-url", "https://api.deepseek.com", "--model", "deepseek-reasoner"], more.target);
    const again = await projection(root);
    expect(again.providers[0]!.models).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(again.defaultModel).toBe(config.defaultModel);
  });

  it("leaves the configuration and the key file alone when the new model does not validate or has no key", async () => {
    const root = await home();
    const original = JSON.stringify(seedHostConfig({ workspace: root }));
    await writeFile(join(root, "host.json"), original);
    const base = ["model", "add", "--provider", "p", "--type", "openai-completions", "--model", "m"];
    await expect(runSeedCommand([...base, "--base-url", "https://example.com"], io(root).target)).rejects.toThrow("No key for p");
    await expect(runSeedCommand([...base, "--base-url", "http://example.com", "--key", "k"], io(root).target)).rejects.toThrow("HTTPS or loopback");
    await expect(runSeedCommand(["model", "add", "--provider", "p"], io(root).target)).rejects.toThrow("needs --provider");
    await expect(runSeedCommand(["model", "add", "--provider", "p", "--type", "nope", "--model", "m", "--base-url", "https://x.test", "--key", "k"], io(root).target)).rejects.toThrow("--type must be");
    expect(await readFile(join(root, "host.json"), "utf8")).toBe(original);
    await expect(stat(join(root, "env"))).rejects.toThrow();
  });

  it("shows help for model add and the other commands instead of rejecting --help", async () => {
    const root = await home();
    for (const argv of [["model", "add", "--help"], ["model", "add", "-h"], ["model", "--help"]]) {
      const shown = io(root);
      expect(await runSeedCommand(argv, shown.target)).toBe(0);
      expect(shown.text()).toContain("Usage: actspace-agent model add --provider <id> --type <type> --base-url <url> --model <name>");
      expect(shown.text()).toContain("--key-stdin");
    }
    for (const command of ["pair", "status", "devices", "revoke"]) {
      const shown = io(root);
      expect(await runSeedCommand([command, "--help"], shown.target)).toBe(0);
      expect(shown.text()).toContain(`Usage: actspace-agent ${command}`);
    }
    // Help never reads or writes the configuration.
    await expect(stat(join(root, "host.json"))).rejects.toThrow();
  });

  it("never restarts a service when modifying a connection", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    const out = io(root);
    const args = ["model", "add", "--provider", "p", "--type", "openai-completions", "--model", "m", "--base-url", "https://x.test", "--key", "dummy"];
    await runSeedCommand(args, out.target);
    expect(out.text()).toContain("next run");
    await expect(runSeedCommand([...args, "--restart"], out.target)).rejects.toThrow("Unexpected");
  });
});

describe("pair --ssh-alias", () => {
  it("prints the direct code and the SSH tunnel code on two lines that share one pairing code", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    const { HostAdmin } = await import("@actspace/agent-host");
    let pairs = 0;
    const admin = new HostAdmin(root, async request => { if (request.command === "pair") pairs++; return { code: "K7QDM2XP", expiresAt: Date.now() + 600_000 }; });
    await admin.open(); admin.start();
    try {
      const shown = io(root);
      expect(await runSeedCommand(["pair", "--address", "115.159.41.52", "--ssh-alias", "EV"], shown.target)).toBe(0);
      expect(shown.text()).toContain("Direct (TCP 4317 must be open):\n  actspace://115.159.41.52:4317/K7QD-M2XP\nSSH tunnel:\n  actspace+ssh://EV:4317/K7QD-M2XP\n");
      expect(shown.text()).toContain("Warning: 115.159.41.52 looks like a public address");
      expect(pairs).toBe(1);
      // Without the option the output is the one code it always was.
      const plain = io(root);
      await runSeedCommand(["pair", "--address", "115.159.41.52"], plain.target);
      expect(plain.text()).not.toContain("actspace+ssh");
      for (const alias of ["-bad", "a b", "user@host", ""]) await expect(runSeedCommand(["pair", "--address", "1.2.3.4", "--ssh-alias", alias], io(root).target), alias).rejects.toThrow();
      expect(pairs).toBe(2);
    } finally { await admin.close(); }
  }, 30_000);
});

describe("model auth scheme and the shared model writer", () => {
  const anthropic = ["model", "add", "--provider", "relay", "--type", "anthropic-messages", "--base-url", "https://relay.example", "--model", "claude-sonnet-5", "--key", "sk-relay"];
  it("model add --auth-scheme writes it for anthropic-messages, keeps it on a merge, and refuses other types and values", async () => {
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    await runSeedCommand([...anthropic, "--auth-scheme", "bearer"], io(root).target);
    expect((await projection(root)).providers[0]).toMatchObject({ id: "relay", authScheme: "bearer", models: ["claude-sonnet-5"] });
    await runSeedCommand(["model", "add", "--provider", "relay", "--type", "anthropic-messages", "--base-url", "https://relay.example", "--model", "claude-haiku-5"], io(root).target);
    expect((await projection(root)).providers[0]).toMatchObject({ authScheme: "bearer", models: ["claude-sonnet-5", "claude-haiku-5"] });
    await expect(runSeedCommand([...anthropic, "--auth-scheme", "basic"], io(root).target)).rejects.toThrow("--auth-scheme must be");
    await expect(runSeedCommand(["model", "add", "--provider", "p", "--type", "openai-completions", "--base-url", "https://x.test", "--model", "m", "--key", "k", "--auth-scheme", "bearer"], io(root).target)).rejects.toThrow("only applies to");
    const shown = io(root); await runSeedCommand(["model", "add", "--help"], shown.target);
    expect(shown.text()).toContain("--auth-scheme");
  }, 30_000);

  it("rotates one credential without replacing the other connections", async () => {
    const root = await home();
    const path = join(root, "host.json");
    const original = JSON.stringify({ ...seedHostConfig({ workspace: root }), hostName: "box" });
    await writeFile(path, original);
    await runSeedCommand(anthropic, io(root).target);
    await runSeedCommand(["model", "add", "--provider", "p", "--type", "openai-responses", "--model", "m", "--default", "--base-url", "https://x.test", "--key", "second"], io(root).target);
    await runSeedCommand([...anthropic.slice(0, -1), "rotated"], io(root).target);
    expect((await projection(root)).defaultModel).toBe("p/m");
    const file = await readFile(join(root, "secrets.json"), "utf8");
    expect(file).not.toContain("sk-relay");
    expect(Object.values(JSON.parse(file).providerCredentials).sort()).toEqual(["rotated", "second"]);
    expect(await readFile(path, "utf8")).toBe(original);
    await writeFile(path, "{");
    await expect(runSeedCommand(anthropic, io(root).target)).rejects.toThrow();
    expect(await readFile(join(root, "secrets.json"), "utf8")).toBe(file);
  });
});
