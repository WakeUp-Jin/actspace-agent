import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, SEED_COMMANDS, usage } from "../args";
import { restartCommand, runSeedCommand, type SeedCommandIo } from "../runtime-v2/seed-command";
import {
  connectionAddress, defaultHostConfigPath, defaultWorkspacePath, isPrivateAddress, parseEnvFile, publicAddressWarning, readEnvFile, removeEnvFileValue, seedHostConfig, setEnvFileValue,
} from "../runtime-v2/seed-home";
import { createHostModelWriter } from "../runtime-v2/seed-model";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function home(): Promise<string> { const root = await mkdtemp(join(tmpdir(), "seed-cli-")); roots.push(root); return root; }

function io(root: string, overrides: Partial<SeedCommandIo> & { stdin?: string } = {}) {
  const out: string[] = [];
  const target: SeedCommandIo = { stdout: text => { out.push(text); }, stderr: text => { out.push(text); }, readStdin: async () => overrides.stdin ?? "", env: { ACTSPACE_HOME: root, ...overrides.env }, loadHost: () => import("@actspace/agent-host"), ...(overrides.route ? { route: overrides.route } : {}), ...(overrides.uid === undefined ? {} : { uid: overrides.uid }) };
  return { target, text: () => out.join("") };
}

describe("seed home", () => {
  it("defaults to a model-less, all-interface server with ~/workspace, never the home directory itself", async () => {
    const root = await home();
    expect(defaultHostConfigPath({ ACTSPACE_HOME: root })).toBe(join(root, "host.json"));
    expect(seedHostConfig({ workspace: "/srv" })).toMatchObject({ dataRoot: ".", allowedOrigins: ["*"], listen: { address: "0.0.0.0", port: 4317 }, providers: [], workspaces: [{ path: "/srv" }], hand: { permissionCeiling: "default" } });
    expect(seedHostConfig()).not.toHaveProperty("defaultModel");
    expect(defaultWorkspacePath()).toBe(join(homedir(), "workspace"));
    expect(seedHostConfig()).toMatchObject({ workspaces: [{ id: "main", path: join(homedir(), "workspace") }] });
    expect((seedHostConfig() as { workspaces: { path: string }[] }).workspaces[0]!.path).not.toBe(homedir());
  });

  it("reads and writes the secrets file with owner-only mode, replacing earlier values", async () => {
    const root = await home(), path = join(root, "env");
    expect(await readEnvFile(path)).toEqual({});
    await setEnvFileValue(path, "A_KEY", "one");
    await setEnvFileValue(path, "B_KEY", "two words");
    await setEnvFileValue(path, "A_KEY", "three");
    expect(await readFile(path, "utf8")).toBe("A_KEY=three\nB_KEY=two words\n");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(parseEnvFile("# c\nX=\"q\"\n\nY = v \nbad line\n")).toEqual({ X: "q", Y: "v" });
    await expect(setEnvFileValue(path, "lower", "x")).rejects.toThrow("Invalid environment variable name");
    await expect(setEnvFileValue(path, "OK", "a\nb")).rejects.toThrow("single non-empty line");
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
    await writeFile(join(root, "host.json"), JSON.stringify({ ...seedHostConfig({ workspace: root }) }));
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
    const config = JSON.parse(await readFile(join(root, "host.json"), "utf8"));
    expect(config.providers).toEqual([{ id: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com", keyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-chat"] }]);
    expect(config.defaultModel).toBe("deepseek/deepseek-chat");
    expect(config.providers[0]).not.toHaveProperty("key");
    expect(await readFile(join(root, "env"), "utf8")).toBe("DEEPSEEK_API_KEY=sk-test\n");
    expect(added.text()).toContain("becomes a full Agent");
    expect(added.text()).not.toContain("sk-test");
    // A second model on the same provider keeps the default and merges the model list; the key stays.
    const more = io(root);
    await runSeedCommand(["model", "add", "--provider", "deepseek", "--type", "openai-completions", "--base-url", "https://api.deepseek.com", "--model", "deepseek-reasoner"], more.target);
    const again = JSON.parse(await readFile(join(root, "host.json"), "utf8"));
    expect(again.providers[0].models).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(again.defaultModel).toBe("deepseek/deepseek-chat");
    expect(more.text()).toContain("available after the server restarts");
  }, 30_000);

  it("leaves the configuration and the key file alone when the new model does not validate or has no key", async () => {
    const root = await home();
    const original = JSON.stringify(seedHostConfig({ workspace: root }));
    await writeFile(join(root, "host.json"), original);
    const base = ["model", "add", "--provider", "p", "--type", "openai-completions", "--model", "m"];
    await expect(runSeedCommand([...base, "--base-url", "http://example.com"], io(root).target)).rejects.toThrow("No key for P_API_KEY");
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

  it("names the restart command for the user the service runs as", async () => {
    expect(restartCommand(0)).toBe("systemctl restart actspace-agent");
    expect(restartCommand(1000)).toBe("systemctl --user restart actspace-agent");
    const root = await home();
    await writeFile(join(root, "host.json"), JSON.stringify(seedHostConfig({ workspace: root })));
    const args = ["model", "add", "--provider", "deepseek", "--type", "openai-completions", "--base-url", "https://api.deepseek.com", "--model", "deepseek-chat", "--key", "sk-test"];
    const asRoot = io(root, { uid: 0 });
    await runSeedCommand(args, asRoot.target);
    expect(asRoot.text()).toContain("`systemctl restart actspace-agent`");
    expect(asRoot.text()).not.toContain("--user");
    const asUser = io(root, { uid: 1000 });
    await runSeedCommand(args, asUser.target);
    expect(asUser.text()).toContain("`systemctl --user restart actspace-agent`");
  }, 30_000);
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
    expect(JSON.parse(await readFile(join(root, "host.json"), "utf8")).providers[0]).toMatchObject({ id: "relay", authScheme: "bearer", models: ["claude-sonnet-5"] });
    await runSeedCommand(["model", "add", "--provider", "relay", "--type", "anthropic-messages", "--base-url", "https://relay.example", "--model", "claude-haiku-5"], io(root).target);
    expect(JSON.parse(await readFile(join(root, "host.json"), "utf8")).providers[0]).toMatchObject({ authScheme: "bearer", models: ["claude-sonnet-5", "claude-haiku-5"] });
    await expect(runSeedCommand([...anthropic, "--auth-scheme", "basic"], io(root).target)).rejects.toThrow("--auth-scheme must be");
    await expect(runSeedCommand(["model", "add", "--provider", "p", "--type", "openai-completions", "--base-url", "https://x.test", "--model", "m", "--key", "k", "--auth-scheme", "bearer"], io(root).target)).rejects.toThrow("only applies to");
    const shown = io(root); await runSeedCommand(["model", "add", "--help"], shown.target);
    expect(shown.text()).toContain("--auth-scheme");
  }, 30_000);

  async function writerFixture() {
    const root = await home(), host = join(root, "host.json"), env = join(root, "env");
    await writeFile(host, JSON.stringify({ ...seedHostConfig({ workspace: root }), hostName: "box" }));
    const reader = await import("@actspace/agent-host");
    return { root, host, env, writer: createHostModelWriter({ configPath: host, envPath: env, reader, env: {} }), read: async () => JSON.parse(await readFile(host, "utf8")) };
  }
  const deepseek = { providerId: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", key: "sk-test-deepseek" } as const;
  it("sets the model on a hand, replaces it (the old provider and its key are gone), and removes it again", async () => {
    const { writer, host, env, read } = await writerFixture();
    expect(await writer.write(deepseek)).toEqual({ ok: true });
    expect(await read()).toMatchObject({ hostName: "box", defaultModel: "deepseek/deepseek-chat", providers: [{ id: "deepseek", type: "openai-completions", keyEnv: "DEEPSEEK_API_KEY", models: ["deepseek-chat"] }] });
    expect(await readFile(env, "utf8")).toBe("DEEPSEEK_API_KEY=sk-test-deepseek\n");
    expect(await readFile(host, "utf8")).not.toContain("sk-test-deepseek");
    await setEnvFileValue(env, "OTHER_SETTING", "kept");
    expect(await writer.write({ providerId: "relay", type: "anthropic-messages", baseUrl: "https://relay.example", authScheme: "bearer", model: "claude-sonnet-5", key: "sk-relay" })).toEqual({ ok: true });
    const replaced = await read();
    expect(replaced.providers).toEqual([{ id: "relay", type: "anthropic-messages", baseUrl: "https://relay.example", keyEnv: "RELAY_API_KEY", models: ["claude-sonnet-5"], authScheme: "bearer" }]);
    expect(replaced.defaultModel).toBe("relay/claude-sonnet-5");
    expect(await readEnvFile(env)).toEqual({ OTHER_SETTING: "kept", RELAY_API_KEY: "sk-relay" });   // the old key was removed, other entries stay
    expect(await writer.write({ ...deepseek, key: "sk-new" })).toEqual({ ok: true });
    expect(await readEnvFile(env)).toEqual({ OTHER_SETTING: "kept", DEEPSEEK_API_KEY: "sk-new" });
    // Same provider again: the key is overwritten, not duplicated or deleted.
    expect(await writer.write({ ...deepseek, model: "deepseek-reasoner", key: "sk-newer" })).toEqual({ ok: true });
    expect((await read()).providers[0].models).toEqual(["deepseek-reasoner"]);
    expect(await readEnvFile(env)).toEqual({ OTHER_SETTING: "kept", DEEPSEEK_API_KEY: "sk-newer" });
    expect(await writer.write(null)).toEqual({ ok: true });
    const removed = await read();
    expect(removed.providers).toEqual([]); expect(removed).not.toHaveProperty("defaultModel"); expect(removed.hostName).toBe("box");
    expect(await readEnvFile(env)).toEqual({ OTHER_SETTING: "kept" });
    expect((await stat(env)).mode & 0o777).toBe(0o600);
  }, 30_000);
  it("rejects a configuration the Host would not start with, with the reason, and changes neither file", async () => {
    const { writer, host, env, read } = await writerFixture();
    await writer.write(deepseek);
    const [hostBefore, envBefore] = [await readFile(host, "utf8"), await readFile(env, "utf8")];
    for (const [change, reason] of [
      [{ baseUrl: "http://example.com" }, "HTTPS or loopback"], [{ providerId: "a/b" }, "identifier"], [{ authScheme: "bearer" }, "only applies to anthropic-messages"],
      [{ model: " " }, "string"], [{ key: "a\nb" }, "single non-empty line"],
    ] as const) {
      const result = await writer.write({ ...deepseek, key: "sk-other", ...change });
      expect(result, JSON.stringify(change)).toMatchObject({ ok: false });
      expect((result as { reason: string }).reason).toContain(reason);
      expect((result as { reason: string }).reason).not.toContain("sk-other");
      expect(await readFile(host, "utf8")).toBe(hostBefore); expect(await readFile(env, "utf8")).toBe(envBefore);
    }
    expect((await read()).providers[0].id).toBe("deepseek");
  }, 30_000);
  it("throws, rather than blaming the caller, when the configuration file cannot be read", async () => {
    const { writer, host } = await writerFixture();
    await rm(host);
    await expect(writer.write(deepseek)).rejects.toThrow("ENOENT");
  });
  it("removes a variable from the secrets file only when it is there", async () => {
    const root = await home(), path = join(root, "env");
    await removeEnvFileValue(path, "A_KEY");                  // no file: nothing happens
    await setEnvFileValue(path, "A_KEY", "1"); await setEnvFileValue(path, "B_KEY", "2");
    await removeEnvFileValue(path, "C_KEY");
    expect(await readFile(path, "utf8")).toBe("A_KEY=1\nB_KEY=2\n");
    await removeEnvFileValue(path, "A_KEY");
    expect(await readFile(path, "utf8")).toBe("B_KEY=2\n");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(removeEnvFileValue(path, "lower")).rejects.toThrow("Invalid environment variable name");
  });
});
