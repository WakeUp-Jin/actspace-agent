import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { assertNoLegacyPathEnv } from "@actspace/shared";
import { startRemoteHost } from "./host";
import { defaultHostConfigPath, initSeedHome } from "./seed-home";
import { desktopStart } from "./desktop-start";
import { spawn } from "node:child_process";
const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<typeof import("@actspace/agent-host")>;
export async function runHostCommand(argv: readonly string[]): Promise<number> {
  try { return await execute(argv); }
  catch (error) {
    if (!desktopStart) throw error;
    if (process.connected) {
      const detail = error instanceof Error ? error.message : "";
      const message = detail.includes("chmod 600") ? "请使用 chmod 600 限制 secrets.json 的访问权限。"
        : /数据目录锁冲突|服务正在运行/.test(detail) ? "数据目录锁冲突，服务正在运行。"
        : detail.includes("listen EADDRINUSE") ? "监听端口已被占用。"
        : "无法启动本机服务，请检查配置和数据目录。";
      await desktopStart.report({ kind: "failed", failure: { message } }).catch(() => {});
      if (process.connected) process.disconnect();
    }
    return 1;
  }
}

async function execute(argv: readonly string[]) {
  assertNoLegacyPathEnv(process.env);
  const [command, ...args] = argv;
  if (!command || !["init", "check", "serve", "status", "pair", "devices", "revoke", "stop"].includes(command)) throw new Error("Usage: host init|check|serve|status|pair|devices|revoke|stop [--config PATH] [--device ID] [--force] (default config: ~/.actspace/host.json)");
  let configPath: string | undefined, deviceId: string | undefined, force = false, mock = false, server = false, desktop = false, replace = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--config" || flag === "--device") { const value = args[++index]; if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`); if (flag === "--config") configPath = resolve(value); else deviceId = value; }
    else if (flag === "--force" && command === "stop") force = true;
    else if (flag === "--mock" && command === "serve") mock = true;
    else if (flag === "--systemd" && ["init", "serve", "check"].includes(command)) server = true;
    else if (flag === "--desktop" && command === "serve") desktop = true;
    else if (flag === "--replace" && command === "serve") replace = true;
    else throw new Error(`Unknown Host option ${flag}`);
  }
  if ((server && desktop) || (replace && !desktop)) throw new Error("Invalid Host launch mode");
  const launch = desktop ? "desktop" : server ? "systemd" : "manual";
  const localToken = await desktopStart?.token;
  if (desktop && !localToken) throw new Error("Invalid Host desktop startup channel");
  configPath ??= defaultHostConfigPath();
  const module = await dynamicImport("@actspace/agent-host");
  if (command === "init") {
    await module.withOfflineSettings(dirname(configPath), () => initSeedHome(configPath!, { server }));
    process.stdout.write(`Created ${configPath}\n`); return 0;
  }
  if (["status", "pair", "devices", "revoke", "stop"].includes(command)) {
    // Management must remain usable even if a provider credential is temporarily unavailable.
    const raw: unknown = JSON.parse(await readFile(configPath, "utf8"));
    if (!raw || typeof raw !== "object" || !("dataRoot" in raw) || typeof raw.dataRoot !== "string") throw new Error("Invalid Host dataRoot");
    const result = await module.requestHostAdmin(resolve(dirname(configPath), raw.dataRoot), command as import("@actspace/agent-host").AdminCommand, { ...(deviceId ? { deviceId } : {}), ...(force ? { force } : {}) });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); return 0;
  }
  desktopStart?.signal.throwIfAborted();
  const path = configPath;
  const workspace = resolve(dirname(path), "..", "." + basename(dirname(path)) + "-workspace");
  let initialize: (() => Promise<void>) | undefined;
  const config: import("@actspace/agent-host").HostConfig = await module.readHostConfig(path, launch).catch(error => {
    if (!desktop || error.code !== "ENOENT" || error.path !== path) throw error;
    initialize = () => initSeedHome(path, { workspace });
    return { schemaVersion: 1 as const, listen: { address: "127.0.0.1", port: 0 }, dataRoot: dirname(path),
      workspaces: [{ id: "main", name: "Workspace", path: workspace }], providers: [], allowedOrigins: [] };
  });
  if (!initialize) await module.assertWorkspacesUsableInSandbox(config, { configPath });
  if (command === "check") {
    const store = await module.ServiceSettings.readOnly(config.dataRoot);
    try {
      for (const provider of module.modelConfig(store.current).providers)
        if (!store.read("connection", provider.id)) throw new Error("Missing provider credential: " + provider.id);
    } finally { await store.dispose(); }
    process.stdout.write("Host configuration valid\n");
    if (config.webRoot && config.allowedOrigins.length === 0) process.stdout.write("Warning: webRoot is set but allowedOrigins is empty. Only local pages can connect.\n");
    return 0;
  }
  const host = await startRemoteHost(config, {
    mock, launch, replace, initialize, localToken, signal: desktopStart?.signal, connected: () => process.connected,
    forceExit: () => process.exit(1),
    onStopped: restart => {
      if (desktop && process.connected) process.disconnect();
      if (restart && launch === "manual") spawn(process.execPath, process.argv.slice(1), { stdio: "inherit" }).unref();
    },
  });
  if (desktopStart) {
    try {
      await desktopStart.report({ kind: "listening", address: "127.0.0.1", port: host.port,
        state: host.state() === "ready" ? "ready" : "blocked", epoch: host.epoch, owner: { ...host.owner, launch: "desktop" } });
    } catch (error) { await host.stop(true); throw error; }
  } else process.stdout.write(`${JSON.stringify({ hostId: host.hostId, address: host.address, port: host.port, state: host.state() })}\n`);
  const stop = () => { void host.stop(desktop).catch(() => { process.stderr.write("Host shutdown failed\n"); process.exitCode = 1; }); };
  process.once("SIGTERM", stop); process.once("SIGINT", stop);
  return 0;
}
