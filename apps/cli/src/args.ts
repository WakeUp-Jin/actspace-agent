import { CliUsageError } from "./errors";
import type { PermissionMode, RunCommandOptions } from "./types";

export type ParsedCli =
  | { command: "run"; options: RunCommandOptions }
  | { command: "version" }
  | { command: "help"; options: RunCommandOptions };

const DEFAULT_OPTIONS: RunCommandOptions = {
  permissionMode: "default",
  permissionModeExplicit: false,
  outputFormat: "text",
  mock: false,
};

export function parseCliArgs(argv: string[]): ParsedCli {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    return { command: "help", options: { ...DEFAULT_OPTIONS } };
  }
  if (command === "--version" || command === "version" || command === "-v") {
    if (rest.length > 0) throw new CliUsageError("version does not accept options");
    return { command: "version" };
  }

  if (command !== "run") {
    throw new CliUsageError(`Unknown command: ${command}`);
  }

  const options: RunCommandOptions = { ...DEFAULT_OPTIONS };

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    switch (arg) {
      case "--input":
        options.input = readValue(rest, ++i, arg);
        break;
      case "--input-file":
        options.inputFile = readValue(rest, ++i, arg);
        break;
      case "--workspace":
        options.workspace = readValue(rest, ++i, arg);
        break;
      case "--permission-mode":
        options.permissionMode = parsePermissionMode(readValue(rest, ++i, arg));
        options.permissionModeExplicit = true;
        break;
      case "--json":
        setOutputFormat(options, "json");
        break;
      case "--jsonl":
        setOutputFormat(options, "jsonl");
        break;
      case "--out":
        options.out = readValue(rest, ++i, arg);
        break;
      case "--mock":
        options.mock = true;
        break;
      case "--model":
        options.model = readValue(rest, ++i, arg);
        break;
      case "--data-dir":
        options.dataDir = readValue(rest, ++i, arg);
        break;
      case "--persist":
        options.persist = true;
        break;
      case "--resume":
        options.resume = readValue(rest, ++i, arg);
        options.persist = true;
        break;
      case "--sandbox-inherited":
        options.sandboxInherited = true;
        break;
      case "--approve-all":
        options.approveAll = true;
        break;
      case "--foreign-artifacts":
        options.foreignArtifacts = readValue(rest, ++i, arg);
        break;
      case "--harness":
        options.harness = readValue(rest, ++i, arg);
        break;
      case "--help":
      case "-h":
        return { command: "help", options };
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (options.approveAll && !options.sandboxInherited) throw new CliUsageError("--approve-all requires --sandbox-inherited");
  if (options.foreignArtifacts && (!options.harness || !options.sandboxInherited)) throw new CliUsageError("--foreign-artifacts requires --harness and --sandbox-inherited (evaluation containers only)");
  return { command: "run", options };
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith("--")) {
    throw new CliUsageError(`Missing value for ${flag}`);
  }
  return value;
}

function parsePermissionMode(value: string): PermissionMode {
  if (value === "default" || value === "full-access") {
    return value;
  }
  throw new CliUsageError(`Invalid permission mode: ${value}`);
}

function setOutputFormat(options: RunCommandOptions, format: "json" | "jsonl"): void {
  if (options.outputFormat !== "text" && options.outputFormat !== format) {
    throw new CliUsageError("Use only one of --json or --jsonl");
  }
  options.outputFormat = format;
}

/** `actspace-agent pair | status | devices | revoke | model add`: the commands a person runs on the server after the install (`runtime-v2/seed-command.ts`). */
export const SEED_COMMANDS = ["pair", "status", "devices", "revoke", "model"] as const;
export const SEED_USAGE = [
  "Server commands (the config is ~/.actspace/host.json unless --config is given):",
  "  actspace-agent pair [--address <IP>] [--ssh-alias <name>]  print a connection code (valid 10 minutes, one use); --ssh-alias adds an SSH tunnel code",
  "  actspace-agent upgrade                     install the latest version and restart the service",
  "  actspace-agent uninstall [--purge]         remove service and command; --purge also deletes data",
  "  actspace-agent status                      show the running server",
  "  actspace-agent devices                     list paired devices",
  "  actspace-agent revoke <device-id>          revoke a paired device",
  "  actspace-agent model add --provider <id> --type <openai-completions|openai-responses|anthropic-messages>",
  "                           --base-url <url> --model <name> [--model <name> ...] [--key-env <NAME>] [--key <value> | --key-stdin]",
  "                           [--default] [--restart]",
  "                                             add a model; the server becomes a full Agent after it restarts",
].join("\n");

export function usage(): string {
  return [
    "Usage:",
    "  actspace-agent run --input <text> [--workspace <path>] [options]",
    "  actspace-agent run --input-file <path> [--workspace <path>] [options]",
    "  <task> | actspace-agent run [--workspace <path>] [options]",
    "",
    "Options:",
    "  --workspace <path> (default: current directory)",
    "  --permission-mode <default|full-access>",
    "  --json",
    "  --jsonl",
    "  --out <directory>",
    "  --data-dir <directory> (this process's home directory; default ~/.actspace, or ACTSPACE_HOME)",
    "  --persist (write a Journal under <home>/sessions/)",
    "  --resume <session-id> (implies --persist)",
    "  --model <model-id>",
    "  --mock",
    "  --harness <selection.json> (boot this Harness selection; needs a --data-dir without selection history",
    "                              that holds its artifacts in harness/artifacts/)",
    "  --approve-all (evaluation containers only: automatically approve ask; requires --sandbox-inherited)",
    "  --foreign-artifacts <directory> (evaluation containers only: relocate foreign artifacts for --harness)",
    "  --sandbox-inherited (only for the evaluation sandbox launcher: Bash runs without its own sandbox,",
    "                       relying on the outer one)",
    "",
    SEED_USAGE,
  ].join("\n");
}
