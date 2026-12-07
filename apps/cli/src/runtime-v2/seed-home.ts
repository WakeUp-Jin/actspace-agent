import { createSocket } from "node:dgram";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces } from "node:os";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { resolveRuntimeDataRoot } from "./data-root";

/** Where a server started from the seed keeps its settings: `host.json` and the secrets file `env` in the home directory. */
export const HOST_CONFIG_FILE = "host.json";
export const HOST_ENV_FILE = "env";
export const DEFAULT_LISTEN_PORT = 4317;

export function defaultHostHome(env: NodeJS.ProcessEnv = process.env): string { return resolveRuntimeDataRoot(undefined, env); }
export function defaultHostConfigPath(env: NodeJS.ProcessEnv = process.env): string { return join(defaultHostHome(env), HOST_CONFIG_FILE); }
export function defaultHostEnvPath(env: NodeJS.ProcessEnv = process.env): string { return join(defaultHostHome(env), HOST_ENV_FILE); }

/**
 * The default workspace of a fresh server: `~/workspace`, never the home directory itself. The sandbox keeps credential
 * directories and the secrets file in the home directory unreadable, and Linux cannot make a directory writable around
 * such a hole, so a home-directory workspace would make every command fail.
 */
export function defaultWorkspacePath(home: string = homedir()): string { return join(home, "workspace"); }

/** The default configuration of a fresh server (design agent-core-seed-and-hand.md 11): no model, so a hand; `~/workspace` as workspace; listening on all interfaces. */
export function seedHostConfig(options: { workspace?: string } = {}): Record<string, unknown> {
  return {
    schemaVersion: 1, dataRoot: ".", listen: { address: "0.0.0.0", port: DEFAULT_LISTEN_PORT }, allowedOrigins: ["*"],
    workspaces: [{ id: "main", name: "Workspace", path: options.workspace ?? defaultWorkspacePath() }], providers: [],
    hand: { permissionCeiling: "default" },
  };
}

/** `host init`: writes the seed configuration (never over an existing one) and creates its workspace directory, which has to exist before the first command runs. */
export async function initSeedHome(configPath: string): Promise<void> {
  const seed = seedHostConfig();
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(seed, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  for (const workspace of seed.workspaces as { path: string }[]) await mkdir(workspace.path, { recursive: true });
}

/** `NAME=value` lines (what systemd's `EnvironmentFile` reads). Blank lines and `#` comments are skipped; one pair of quotes around a value is dropped. */
export function parseEnvFile(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (match === null || line.trimStart().startsWith("#")) continue;
    const value = match[2]!.trim();
    result[match[1]!] = /^(["']).*\1$/.test(value) && value.length >= 2 ? value.slice(1, -1) : value;
  }
  return result;
}

export async function readEnvFile(path: string): Promise<Record<string, string>> {
  try { return parseEnvFile(await readFile(path, "utf8")); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
}

/** Sets `name` in the env file, replacing an earlier line for it, with the owner-only mode secrets need. */
export async function setEnvFileValue(path: string, name: string, value: string): Promise<void> {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`Invalid environment variable name: ${name}`);
  if (/[\r\n]/.test(value) || value.length === 0) throw new Error("A key must be a single non-empty line.");
  let lines: string[] = [];
  try { lines = (await readFile(path, "utf8")).split(/\r?\n/); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const entry = `${name}=${value}`;
  const index = lines.findIndex(line => new RegExp(`^\\s*${name}\\s*=`).test(line));
  if (index >= 0) lines[index] = entry; else lines.push(entry);
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, `${lines.join("\n")}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

/** Removes `name` from the env file (nothing happens when it, or the file, is not there). */
export async function removeEnvFileValue(path: string, name: string): Promise<void> {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`Invalid environment variable name: ${name}`);
  let text: string;
  try { text = await readFile(path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const pattern = new RegExp(`^\\s*${name}\\s*=`);
  const lines = text.split(/\r?\n/);
  const kept = lines.filter(line => !pattern.test(line));
  if (kept.length === lines.length) return;
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, kept.join("\n"), { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

/** Puts the secrets file's values into `env` where the process has none; the environment the server was started with wins. */
export async function loadEnvFileInto(path: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  for (const [name, value] of Object.entries(await readEnvFile(path))) if (env[name] === undefined) env[name] = value;
}

/** Private, loopback and link-local addresses, and the shared 100.64/10 range cloud providers and carriers use. */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address.replace(/^\[|\]$/g, ""));
  const bare = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (kind === 4) {
    const [a, b] = bare.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (kind === 6) return bare === "::1" || bare === "::" || /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare);
  return bare === "localhost" || bare.endsWith(".local") || bare.endsWith(".lan") || bare.endsWith(".internal");
}

/** The one-line warning for a connection code that points at a public address (design 9: no encryption layer before V4). */
export function publicAddressWarning(address: string): string | undefined {
  if (isPrivateAddress(address)) return undefined;
  return `Warning: ${address} looks like a public address, and the connection is plain ws:// (no encryption): anyone on the path can read credentials and content. Until the encryption layer ships, allow only your own IP in the cloud security group, or use an SSH tunnel.`;
}

/** The address of the network interface the default route leaves through. A UDP "connect" sends nothing; it only asks the kernel which local address it would use. */
export async function defaultRouteAddress(): Promise<string | undefined> {
  const viaSocket = await new Promise<string | undefined>(resolve => {
    const socket = createSocket("udp4");
    const done = (value: string | undefined) => { try { socket.close(); } catch { /* already closed */ } resolve(value); };
    const timer = setTimeout(() => done(undefined), 1000); timer.unref();
    socket.once("error", () => done(undefined));
    try { socket.connect(53, "8.8.8.8", () => { const address = socket.address().address; clearTimeout(timer); done(address === "0.0.0.0" ? undefined : address); }); } catch { done(undefined); }
  });
  if (viaSocket !== undefined) return viaSocket;
  for (const list of Object.values(networkInterfaces())) for (const item of list ?? []) if (item.family === "IPv4" && !item.internal) return item.address;
  return undefined;
}

/** What the connection code names: `--address`, else a specific listen address, else the default route's address. */
export async function connectionAddress(options: { explicit?: string; listen: string; route?: () => Promise<string | undefined> }): Promise<{ address: string; reachable: boolean }> {
  if (options.explicit !== undefined) return { address: options.explicit, reachable: true };
  if (!["0.0.0.0", "::", "127.0.0.1", "::1", "localhost"].includes(options.listen)) return { address: options.listen, reachable: true };
  if (["127.0.0.1", "::1", "localhost"].includes(options.listen)) return { address: options.listen, reachable: false };
  const found = await (options.route ?? defaultRouteAddress)();
  if (found === undefined) throw new Error("Cannot tell which address to put in the connection code; pass --address <IP>.");
  return { address: found, reachable: true };
}
