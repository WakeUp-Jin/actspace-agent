import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { assertNoLegacyPathEnv } from "@actspace/shared";
import { SSH_ALIAS_PATTERN, formatConnectionCode, formatPairCode } from "@actspace/shared/host-protocol";
import {
  connectionAddress, defaultHostConfigPath, defaultHostEnvPath, publicAddressWarning, readEnvFile,
} from "./seed-home";
import { commitModelConfig, defaultKeyEnv, readRawHostConfig } from "./seed-model";
const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<typeof import("@actspace/agent-host")>;

type Management = { configPath: string; dataRoot: string; listen: { address: string; port: number } };
type Write = (text: string) => void;
export type SeedCommandIo = {
  stdout: Write; stderr: Write; readStdin: () => Promise<string>; env: NodeJS.ProcessEnv; route?: () => Promise<string | undefined>;
  /** The user the command runs as; defaults to the process's. Root gets the system-level service name, others the user-level one. */
  uid?: number;
  /** The Host package is ESM and the CLI is CommonJS, so it is imported dynamically; tests hand in their own import. */
  loadHost?: () => Promise<typeof import("@actspace/agent-host")>;
};

/** Management stays usable while a provider credential is missing, so it reads the config without checking providers. */
async function readManagement(configPath: string): Promise<Management> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(configPath, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`No server configuration at ${configPath}. Run the install script, or create one with \`actspace-agent host init --config ${configPath}\`.`);
    throw error;
  }
  const record = raw as { dataRoot?: unknown; listen?: { address?: unknown; port?: unknown } } | null;
  if (!record || typeof record.dataRoot !== "string") throw new Error("Invalid Host dataRoot");
  const listen = record.listen;
  if (!listen || typeof listen.address !== "string" || typeof listen.port !== "number") throw new Error("Invalid Host listen");
  return { configPath, dataRoot: resolve(dirname(configPath), record.dataRoot), listen: { address: listen.address, port: listen.port } };
}

async function admin(io: SeedCommandIo, management: Management, command: "status" | "pair" | "devices" | "revoke" | "stop", options: { deviceId?: string; force?: boolean } = {}): Promise<unknown> {
  const module = await (io.loadHost ?? (() => dynamicImport("@actspace/agent-host")))();
  try { return await module.requestHostAdmin(management.dataRoot, command, options); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`The server is not running (nothing answers in ${management.dataRoot}). Start it, then run this again.`);
    throw error;
  }
}

function takeOption(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  args.splice(index, 2);
  return value;
}
function takeOptions(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let value = takeOption(args, flag); value !== undefined; value = takeOption(args, flag)) values.push(value);
  return values;
}
function takeFlag(args: string[], flag: string): boolean {
  const index = args.indexOf(flag);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}

const MODEL_ADD_HELP = `Usage: actspace-agent model add --provider <id> --type <type> --base-url <url> --model <name> [options]

Adds a model provider to this server. A server without a model (a hand) becomes a full Agent after it restarts.

Required:
  --provider <id>      Provider id, e.g. deepseek
  --type <type>        One of openai-completions, openai-responses, anthropic-messages
  --base-url <url>     Provider API address (HTTPS, or a loopback address)
  --model <name>       Model name; repeat the option to add several

Options:
  --key <value>        API key (visible in the process list; prefer --key-stdin)
  --key-stdin          Read the API key from standard input
  --key-env <NAME>     Environment variable that holds the key (default: <PROVIDER>_API_KEY)
  --auth-scheme <s>    Anthropic only: x-api-key (default) or bearer (Authorization: Bearer)
  --default            Make the first --model the default model
  --restart            Stop the server so the service manager starts it again with the new configuration
  --config <path>      Server configuration (default: ~/.actspace/host.json)
  -h, --help           Show this help
`;
const COMMAND_HELP: Readonly<Record<string, string>> = {
  pair: "Usage: actspace-agent pair [--address <IP>] [--ssh-alias <name>] [--config <path>]\n\nPrints a connection code (valid 10 minutes, one use) for the desktop app. --address names the address to put in the code when it cannot be guessed. --ssh-alias also prints an SSH tunnel code (actspace+ssh://<name>:<port>/...) that shares the same pairing code; <name> is the SSH config alias the desktop app connects through.\n",
  status: "Usage: actspace-agent status [--config <path>]\n\nPrints the running server's state, role (hand or agent), listen address and counts.\n",
  devices: "Usage: actspace-agent devices [--config <path>]\n\nLists the devices paired with this server.\n",
  revoke: "Usage: actspace-agent revoke <device-id> [--config <path>]\n\nRevokes a paired device; it has to pair again.\n",
};
const HELP_FLAGS = ["--help", "-h"];

/** The restart command that matches how the service was installed: root gets a system service, anyone else a user service. */
export function restartCommand(uid: number | undefined = process.getuid?.()): string {
  return uid === 0 ? "systemctl restart actspace-agent" : "systemctl --user restart actspace-agent";
}

export async function runSeedCommand(argv: readonly string[], io: SeedCommandIo = { stdout: text => process.stdout.write(text), stderr: text => process.stderr.write(text), readStdin: readProcessStdin, env: process.env }): Promise<number> {
  assertNoLegacyPathEnv(io.env);
  const [command, ...args] = argv;
  if (command !== undefined && args.some(arg => HELP_FLAGS.includes(arg))) {
    const help = command === "model" ? (args[0] === "add" || args[0] === undefined || HELP_FLAGS.includes(args[0]) ? MODEL_ADD_HELP : undefined) : COMMAND_HELP[command];
    if (help !== undefined) { io.stdout(help); return 0; }
  }
  const configOption = takeOption(args, "--config");
  const configPath = configOption === undefined ? defaultHostConfigPath(io.env) : resolve(configOption);
  switch (command) {
    case "pair": return pair(args, configPath, io);
    case "status": {
      expectNoArgs(args, "status");
      const management = await readManagement(configPath);
      io.stdout(`${JSON.stringify(await admin(io, management, "status"), null, 2)}\n`);
      return 0;
    }
    case "devices": {
      expectNoArgs(args, "devices");
      const management = await readManagement(configPath);
      io.stdout(`${JSON.stringify(await admin(io, management, "devices"), null, 2)}\n`);
      return 0;
    }
    case "revoke": {
      const device = takeOption(args, "--device") ?? args.shift();
      if (!device) throw new Error("Usage: actspace-agent revoke <device-id>");
      expectNoArgs(args, "revoke");
      const management = await readManagement(configPath);
      await admin(io, management, "revoke", { deviceId: device });
      io.stdout(`Revoked ${device}\n`);
      return 0;
    }
    case "model": return model(args, configPath, io);
    default: throw new Error(`Unknown command: ${command ?? ""}`);
  }
}

function expectNoArgs(args: readonly string[], command: string): void {
  if (args.length > 0) throw new Error(`Unexpected argument for ${command}: ${args[0]}`);
}

async function pair(args: string[], configPath: string, io: SeedCommandIo): Promise<number> {
  const explicit = takeOption(args, "--address"), sshAlias = takeOption(args, "--ssh-alias");
  expectNoArgs(args, "pair");
  if (sshAlias !== undefined && !SSH_ALIAS_PATTERN.test(sshAlias)) throw new Error("--ssh-alias must be an SSH config alias: letters, digits, dots, underscores and hyphens, starting with a letter or digit");
  const management = await readManagement(configPath);
  const target = await connectionAddress({ ...(explicit === undefined ? {} : { explicit }), listen: management.listen.address, ...(io.route ? { route: io.route } : {}) });
  const issued = await admin(io, management, "pair") as { code: string; expiresAt: number };
  const direct = formatConnectionCode({ kind: "direct", host: target.address, port: management.listen.port, code: issued.code });
  if (sshAlias === undefined) io.stdout(`Connection code (valid 10 minutes, one use):\n\n  ${direct}\n\n`);
  else {
    // One pairing code behind both lines: whichever is used first spends it.
    const tunnel = formatConnectionCode({ kind: "ssh", alias: sshAlias, port: management.listen.port, code: issued.code });
    io.stdout(`Direct (TCP ${management.listen.port} must be open):\n  ${direct}\nSSH tunnel:\n  ${tunnel}\nPairing code expires in 10 minutes and works once.\n\n`);
  }
  io.stdout(`In the ActSpace desktop app add a server and paste it, or type the address ${target.address}:${management.listen.port} and the pairing code ${formatPairCode(issued.code)}.\n`);
  if (!target.reachable) io.stdout(`Note: this server listens on ${management.listen.address} only, so other machines cannot reach it directly; use an SSH tunnel or set listen.address to 0.0.0.0.\n`);
  const warning = publicAddressWarning(target.address);
  if (warning) io.stdout(`${warning}\n`);
  return 0;
}

const PROVIDER_TYPES = ["openai-completions", "openai-responses", "anthropic-messages"];

/** `model add`: validates the new configuration (with the key) before replacing the file, stores the key in the secrets file, and says what happens next. */
async function model(args: string[], configPath: string, io: SeedCommandIo): Promise<number> {
  const [action, ...rest] = args;
  if (action !== "add") throw new Error("Usage: actspace-agent model add --provider <id> --type <type> --base-url <url> --model <name> [options]");
  const id = takeOption(rest, "--provider"), type = takeOption(rest, "--type"), baseUrl = takeOption(rest, "--base-url");
  const models = takeOptions(rest, "--model");
  const keyEnvOption = takeOption(rest, "--key-env"), keyValue = takeOption(rest, "--key"), authScheme = takeOption(rest, "--auth-scheme");
  const keyStdin = takeFlag(rest, "--key-stdin"), makeDefault = takeFlag(rest, "--default"), restart = takeFlag(rest, "--restart");
  expectNoArgs(rest, "model add");
  if (!id || !type || !baseUrl || models.length === 0) throw new Error("model add needs --provider, --type, --base-url and at least one --model");
  if (!PROVIDER_TYPES.includes(type)) throw new Error(`--type must be one of ${PROVIDER_TYPES.join(", ")}`);
  if (keyValue !== undefined && keyStdin) throw new Error("Use only one of --key and --key-stdin");
  if (authScheme !== undefined && authScheme !== "x-api-key" && authScheme !== "bearer") throw new Error("--auth-scheme must be x-api-key or bearer");
  if (authScheme !== undefined && type !== "anthropic-messages") throw new Error("--auth-scheme only applies to --type anthropic-messages");
  const keyEnv = keyEnvOption ?? defaultKeyEnv(id);
  const envPath = defaultHostEnvPath(io.env);
  const key = keyValue ?? (keyStdin ? (await io.readStdin()).trim() : undefined);
  const known = { ...await readEnvFile(envPath), ...io.env };
  if (key === undefined && !known[keyEnv]) throw new Error(`No key for ${keyEnv}: pass --key <value> or --key-stdin, or set ${keyEnv} in ${envPath}.`);

  const management = await readManagement(configPath);
  const raw = await readRawHostConfig(configPath);
  const providers = [...(raw.providers ?? [])];
  const existing = providers.findIndex(provider => provider.id === id);
  const scheme = authScheme ?? (type === "anthropic-messages" && existing >= 0 ? providers[existing]!.authScheme : undefined);
  const merged = { id, type, baseUrl, keyEnv, models: [...new Set([...(existing >= 0 ? providers[existing]!.models : []), ...models])], ...(scheme === undefined ? {} : { authScheme: scheme }) };
  if (existing >= 0) providers[existing] = merged; else providers.push(merged);
  const wasHand = (raw.providers ?? []).length === 0;
  const next = { ...raw, providers, defaultModel: wasHand || makeDefault ? `${id}/${models[0]}` : raw.defaultModel };

  // Check the whole new configuration, key included, before touching the real file.
  const module = await (io.loadHost ?? (() => dynamicImport("@actspace/agent-host")))();
  await commitModelConfig({ configPath, envPath, reader: module, known, next, ...(key === undefined ? {} : { key: { name: keyEnv, value: key } }) });

  io.stdout(`Added ${models.map(name => `${id}/${name}`).join(", ")} to ${configPath}${key === undefined ? "" : `; the key is in ${envPath} (${keyEnv})`}.\n`);
  io.stdout(wasHand ? "This server becomes a full Agent after it restarts.\n" : "The new model is available after the server restarts.\n");
  if (restart) {
    try { await admin(io, management, "stop"); io.stdout("The server is stopping; the service manager starts it again with the new configuration.\n"); }
    catch (error) { io.stdout(`The server was not stopped (${error instanceof Error ? error.message : String(error)}); restart it yourself.\n`); }
  } else io.stdout(`Restart the server with your service manager (\`${restartCommand(io.uid)}\`), or run model add with --restart to stop it and let the service manager start it again.\n`);
  return 0;
}

async function readProcessStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}
