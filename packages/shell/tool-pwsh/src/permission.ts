import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { isLexicallyInside } from "@actspace/shared";
import type { GrantAudience, RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SandboxService } from "@actspace/sandbox/types";
import type { ToolPermissionContract } from "@actspace/tool-runtime";
import { PWSH_TOOLS_PLUGIN_ID } from "./manifest.js";
import type { PowerShell } from "./interpreter.js";

export type Args = Readonly<Record<string, RuntimeJsonValue>>;

export async function workingDirectory(root: string, args: Args) {
  const target = path.resolve(root, typeof args.cwd === "string" ? args.cwd : ".");
  if (!isLexicallyInside(path, root, target, { includeRoot: true })) return;
  const [workspaceRoot, cwd] = await Promise.all([realpath(root), realpath(target)]).catch(() => []);
  if (!cwd || !workspaceRoot || !isLexicallyInside(path, workspaceRoot, cwd, { includeRoot: true })) return;
  if (!await stat(cwd).then(info => info.isDirectory(), () => false)) return;
  return { workspaceRoot, cwd };
}

// Bind the approved launch, including the executable identity, without exposing raw command text as an argv grant.
export function digest(shell: PowerShell, args: Args, cwd: string, noSandbox: boolean): string {
  return createHash("sha256").update(JSON.stringify(["pwsh", shell.path, shell.version, shell.identity, args.command, cwd, noSandbox])).digest("hex");
}

/** Coarse hard denials are independent of Bash. They never establish a command as safe or reusable. */
export function rejectCommand(command: string): string | undefined {
  if (!command.trim() || command.length > 15_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(command)) {
    return "Use a non-empty PowerShell command without control characters (maximum 15000 characters).";
  }
  const syntax = command.replace(/'(?:''|[^'])*'|"(?:\x60.|[^"\x60])*"/gu, "literal").replace(/\x60/g, "");
  if (/(?:^|[\s;|&({])(?:[\w.-]+\\)?(?:invoke-expression|iex|remove-item|ri|rm|del|erase|rd|rmdir|format-volume|clear-disk)(?=[\s;|)}]|$)/i.test(syntax)) {
    return "Dynamic evaluation or deletion is not allowed through PowerShell. Use the dedicated file tools.";
  }
  if (/>(?!&[1-6]\b|\s*\$null\b)/i.test(syntax)) return "Use the file tools for output redirection.";
}

/** The same for every `pwsh` decision, whichever interpreter is selected and when none is. */
export const PWSH_AUDIENCE: GrantAudience = Object.freeze({ pluginId: PWSH_TOOLS_PLUGIN_ID, permissionDomain: "pwsh", policyVersion: 1 });

export function permissionContract(shell: PowerShell, sandbox?: SandboxService): ToolPermissionContract {
  return {
    grantAudience: PWSH_AUDIENCE,
    async extractResources(args, context) {
      const directory = await workingDirectory(context.workspaceRoot, args);
      if (!directory) return [];
      const noSandbox = context.mode === "full-access" || args.sandbox_permissions === "require_escalated"
        || !(await sandbox?.status("tool", "pwsh"))?.available;
      return [{
        kind: "process", access: "execute", dynamic: true, ...directory, noSandbox,
        commandDigest: digest(shell, args, directory.cwd, noSandbox),
      }];
    },
    evaluate(args, resources, context) {
      const reason = rejectCommand(String(args.command ?? ""));
      if (reason) return { kind: "deny", code: "PWSH_COMMAND_DENIED", reason };
      const escalated = args.sandbox_permissions === "require_escalated";
      if (escalated !== ("justification" in args) || (escalated && !String(args.justification).trim())) {
        return { kind: "deny", code: "PWSH_ESCALATION_INVALID", reason: "Provide sandbox_permissions and a justification together." };
      }
      const resource = resources[0];
      if (resource?.kind !== "process") return { kind: "deny", code: "WORKSPACE_BOUNDARY_DENIED", reason: "PowerShell cwd must be an existing directory in the workspace." };
      if (context.mode === "full-access") return { kind: "allow" };
      const isolation = resource.noSandbox ? "outside the sandbox" : "in the sandbox";
      return { kind: "ask", risk: "high", reusable: false,
        reason: ("Run once using PowerShell " + shell.version + " (" + shell.path + ") " + isolation + "? " + (args.justification ?? "")).trim() };
    },
  };
}
