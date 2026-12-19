import { stat, realpath } from "node:fs/promises";
import * as nodePath from "node:path";
import { basename, isAbsolute, resolve } from "node:path";
import { isLexicallyInside, workspaceDisplayPath } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { canonicalizeFileResource, type ToolBodyResult, type ToolExecutionContext, type SessionArtifactResolver } from "@actspace/tool-runtime";
import type { ToolPorts } from "./plugin.js";
import { runRipgrep } from "./run-ripgrep.js";
const TRUNCATED_NOTE = "\n\n[Output truncated at 64,000 characters. Narrow the search with a more specific pattern, a path, or a glob.]";
const MAX_GREP_RESULTS = 100;
const MAX_GLOB_RESULTS = 200;
export type NodeToolPortsOptions = { readonly workspaceRoot: string; readonly ripgrepPath?: string; readonly resolveArtifact?: SessionArtifactResolver };
export function createNodeToolPorts(options: NodeToolPortsOptions): ToolPorts { return Object.freeze({ grep: (args, context) => grepTool(args, context, contextWorkspaceRoot(context, options.workspaceRoot), options.ripgrepPath, options.resolveArtifact), glob: (args, context) => globTool(args, context, contextWorkspaceRoot(context, options.workspaceRoot), options.ripgrepPath) }); }
function contextWorkspaceRoot(context: ToolExecutionContext, fallback: string): string {
  return resolve(context.workspaceRoot || fallback);
}

async function grepTool(args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext, workspaceRoot: string, ripgrepPath?: string, resolveArtifact?: SessionArtifactResolver): Promise<ToolBodyResult> {
  const pattern = stringArg(args, "pattern");
  if (!pattern) return failure("INVALID_ARGUMENTS", "pattern is required");
  const pathArg = stringArg(args, "path") || ".";
  try {
    const { path: searchPath, realRoot } = await resolveReadablePath(pathArg, workspaceRoot, context.sessionId, resolveArtifact, context);
    const rgArgs = ["--with-filename", "--null", "--line-number", "--no-heading", "--color", "never", "--max-count", String(MAX_GREP_RESULTS), ...(isWithin(realRoot, searchPath) ? ["--max-filesize", "1M"] : [])];
    const glob = stringArg(args, "glob");
    if (glob) rgArgs.push("--glob", glob);
    rgArgs.push("--", pattern, searchPath);
    const result = await runRipgrep(ripgrepPath, rgArgs, workspaceRoot, context.signal);
    // exitCode 为 null 表示 rg 没跑起来（找不到、超时、被中止），不能当成「没有匹配」吞掉。
    if (result.exitCode === null) return failure("SEARCH_FAILED", result.error || "ripgrep did not complete.");
    if (result.exitCode === 1 || (result.exitCode === 0 && !result.stdout.trim())) return completed(`No matches found for pattern "${pattern}"`);
    if (result.exitCode !== 0) return failure("SEARCH_FAILED", result.error || `ripgrep exited with code ${result.exitCode}`);
    const lines = result.stdout.split(/\r?\n/).filter(Boolean);
    const normalized = lines.map((line) => normalizeSearchLine(line, realRoot)).join("\n");
    const suffix = result.truncated ? TRUNCATED_NOTE : "";
    return completed(`Found ${lines.length} match${lines.length === 1 ? "" : "es"}:\n\n${normalized}${suffix}`, `Found ${lines.length} matches`);
  } catch (error) {
    return ioFailure("search", pathArg, error);
  }
}

async function globTool(args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext, workspaceRoot: string, ripgrepPath?: string): Promise<ToolBodyResult> {
  const pattern = stringArg(args, "pattern");
  if (!pattern) return failure("INVALID_ARGUMENTS", "pattern is required");
  const pathArg = stringArg(args, "path") || ".";
  try {
    const { path: searchRoot, realRoot } = await resolveExistingPath(pathArg, workspaceRoot, context, "read");
    const globPattern = pattern.startsWith("**/") || pattern.includes("/") || pattern.startsWith("!") ? pattern : `**/${pattern}`;
    const result = await runRipgrep(ripgrepPath, ["--files", "--null", "--glob", globPattern, "--color", "never", searchRoot], workspaceRoot, context.signal);
    // exitCode 为 null 表示 rg 没跑起来（找不到、超时、被中止），不能当成「没有匹配」吞掉。
    if (result.exitCode === null) return failure("SEARCH_FAILED", result.error || "ripgrep did not complete.");
    if (result.exitCode === 1 || (result.exitCode === 0 && !result.stdout)) return completed(`No files found matching "${pattern}"`);
    if (result.exitCode !== 0) return failure("SEARCH_FAILED", result.error || `ripgrep exited with code ${result.exitCode}`);
    // --null terminates every path, so a capped final fragment is never passed to stat.
    const paths = result.stdout.split("\0").slice(0, -1).filter(Boolean);
    const entries = await Promise.all(paths.map(async (item) => {
      const absolute = isAbsolute(item) ? item : resolve(searchRoot, item);
      try {
        const fileStat = await stat(absolute);
        return { path: displayPath(absolute, realRoot), size: fileStat.size, mtimeMs: fileStat.mtimeMs };
      } catch {
        return { path: displayPath(absolute, realRoot), size: -1, mtimeMs: 0 };
      }
    }));
    entries.sort((left, right) => right.mtimeMs - left.mtimeMs || left.path.localeCompare(right.path));
    const limited = entries.slice(0, MAX_GLOB_RESULTS);
    const text = limited.map((entry) => `${entry.path} | size: ${entry.size < 0 ? "unknown" : formatBytes(entry.size)} | modified: ${entry.mtimeMs > 0 ? new Date(entry.mtimeMs).toISOString() : "unknown"}`).join("\n");
    const suffix = entries.length > MAX_GLOB_RESULTS ? `\n\n[Showing first ${MAX_GLOB_RESULTS} of ${entries.length} files.]` : result.truncated ? TRUNCATED_NOTE : "";
    return completed(`Found ${entries.length} file${entries.length === 1 ? "" : "s"} matching "${pattern}":\n\n${text}${suffix}`, `Found ${entries.length} files`);
  } catch (error) {
    return ioFailure("glob", pathArg, error);
  }
}

// ripgrep receives a canonical target. Use the corresponding real root for limits and display,
// retaining the original workspace path for lexical checks and permission revalidation.
type SearchTarget = { path: string; realRoot: string };

async function resolveReadablePath(input: string, workspaceRoot: string, sessionId: string, resolveArtifact?: SessionArtifactResolver, context?: ToolExecutionContext): Promise<SearchTarget> {
  const candidate = isAbsolute(input) ? resolve(input) : resolve(workspaceRoot, input);
  if (context?.admittedResources?.length) return resolveExistingPath(input, workspaceRoot, context, "read");
  if (isWithin(workspaceRoot, candidate)) return resolveExistingPath(input, workspaceRoot);
  if (resolveArtifact && isAbsolute(input) && /^[0-9a-f-]{36}$/i.test(basename(candidate))) {
    const artifact = await resolveArtifact(sessionId, basename(candidate));
    if (await realpath(candidate) === artifact.path) return { path: artifact.path, realRoot: await realpath(workspaceRoot) };
  }
  throw new Error(`Path escapes workspace boundary: ${input}`);
}

async function resolveExistingPath(input: string, workspaceRoot: string, context?: ToolExecutionContext, access: "read" | "delete" = "read"): Promise<SearchTarget> {
  if (context?.admittedResources?.length) {
    const [realRoot, path] = await Promise.all([realpath(workspaceRoot), recheckAdmittedFile(input, access, workspaceRoot, context)]);
    return { path, realRoot };
  }
  const candidate = resolveWorkspacePath(input, workspaceRoot);
  const [realRoot, realCandidate] = await Promise.all([realpath(workspaceRoot), realpath(candidate)]);
  if (!isWithin(realRoot, realCandidate)) throw new Error(`Path escapes workspace boundary: ${input}`);
  return { path: realCandidate, realRoot };
}

async function recheckAdmittedFile(input: string, access: "read" | "write" | "delete", workspaceRoot: string, context: ToolExecutionContext): Promise<string> {
  const expected = context.admittedResources?.find((resource) => resource.kind === "file" && resource.access === access);
  if (expected?.kind !== "file") throw new Error("No admitted file resource matches this operation.");
  const actual = await canonicalizeFileResource(input, access, workspaceRoot);
  if (actual.canonicalPath !== expected.canonicalPath || actual.targetKind !== expected.targetKind) throw new Error("File scope changed after permission admission.");
  return actual.canonicalPath;
}

function resolveWorkspacePath(input: string, workspaceRoot: string): string {
  const candidate = isAbsolute(input) ? resolve(input) : resolve(workspaceRoot, input);
  if (!isWithin(workspaceRoot, candidate)) throw new Error(`Path escapes workspace boundary: ${input}`);
  return candidate;
}

function isWithin(root: string, candidate: string): boolean {
  return isLexicallyInside(nodePath, root, candidate, { includeRoot: true });
}


function completed(text: string, summary = text.split("\n", 1)[0] || "Tool completed.", detail?: RuntimeJsonValue): ToolBodyResult {
  return { status: "completed", modelOutput: [{ type: "text", text }], summary, ...(detail === undefined ? {} : { detail: [{ label: "result", value: detail }] }) };
}

function failure(code: string, message: string, retryable = false): ToolBodyResult {
  return { status: "failed", modelOutput: [{ type: "text", text: message }], summary: message, failure: { code, message, retryable } };
}

function ioFailure(action: string, path: string, error: unknown): ToolBodyResult {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("ENOENT")) return failure("FILE_NOT_FOUND", `Path not found: ${path}`);
  if (message.includes("EISDIR")) return failure("NOT_A_FILE", `Path is a directory, not a file: ${path}`);
  return failure("IO_ERROR", `Failed to ${action}: ${message}`);
}

function stringArg(args: Readonly<Record<string, RuntimeJsonValue>>, key: string): string { return typeof args[key] === "string" ? args[key] : ""; }
function displayPath(path: string, workspaceRoot: string): string { return workspaceDisplayPath(nodePath, workspaceRoot, path); }
function normalizeSearchLine(line: string, workspaceRoot: string): string {
  // --null separates the filename from the line number. Only normalize the filename,
  // preserving drive letters, colons and literal backslashes in matched text.
  const end = line.indexOf("\0");
  if (end < 0) return line;
  return displayPath(line.slice(0, end), workspaceRoot) + ":" + line.slice(end + 1);
}
function formatBytes(size: number): string { if (size < 1024) return `${size} B`; const units = ["KB", "MB", "GB", "TB"]; let value = size / 1024; let index = 0; while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; } return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`; }
