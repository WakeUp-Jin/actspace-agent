import { createSocket } from "node:dgram";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces } from "node:os";
import { isIP } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { desktopWorkspaceDirectoryName } from "@actspace/shared";
import { resolveRuntimeDataRoot } from "./data-root";

export const HOST_CONFIG_FILE = "host.json";
export const DEFAULT_LISTEN_PORT = 4317;

export function defaultHostHome(env: NodeJS.ProcessEnv = process.env): string { return resolveRuntimeDataRoot(undefined, env); }
export function defaultHostConfigPath(env: NodeJS.ProcessEnv = process.env): string { return join(defaultHostHome(env), HOST_CONFIG_FILE); }

/**
 * The default workspace of a fresh server: `~/workspace`, never the home directory itself. The sandbox keeps credential
 * directories and the secrets file in the home directory unreadable, and Linux cannot make a directory writable around
 * such a hole, so a home-directory workspace would make every command fail.
 */
export function defaultWorkspacePath(home: string = homedir()): string { return join(home, "workspace"); }
/** 桌面端首次启动时的默认工作目录：数据目录旁边的同名目录加 `-workspace`（`~/.actspace-dev` → `~/.actspace-dev-workspace`）。 */
export function desktopWorkspacePath(configPath: string): string {
  const dataDir = dirname(configPath);
  return resolve(dataDir, "..", desktopWorkspaceDirectoryName(basename(dataDir)));
}

export function seedHostConfig(options: { workspace?: string; server?: boolean } = {}) {
  return {
    schemaVersion: 1, dataRoot: ".", listen: { address: options.server ? "0.0.0.0" : "127.0.0.1", port: DEFAULT_LISTEN_PORT }, allowedOrigins: options.server ? ["*"] : [],
    workspaces: [{ id: "main", name: "Workspace", path: options.workspace ?? defaultWorkspacePath() }],
    hand: { permissionCeiling: "default" },
  };
}

/** `host init`: writes the seed configuration (never over an existing one) and creates its workspace directory, which has to exist before the first command runs. */
export async function initSeedHome(configPath: string, options: Parameters<typeof seedHostConfig>[0] = {}): Promise<void> {
  const seed = seedHostConfig(options);
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(seed, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  for (const workspace of seed.workspaces) await mkdir(workspace.path, { recursive: true });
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
