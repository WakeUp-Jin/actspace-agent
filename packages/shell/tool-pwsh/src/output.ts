import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { homePath } from "@actspace/shared";
import type { BackgroundTaskHost, BackgroundTaskTerminal } from "@actspace/background-tasks";
import { redactToolText, type ToolBodyResult, type ToolExecutionContext } from "@actspace/tool-runtime";
import type { SandboxExecution, SandboxResult } from "@actspace/sandbox/types";

const INLINE = 8_000;
const DISK = 5 * 1024 * 1024;
const WINDOW = 32 * 1024;
const SESSION_CAP = 50 * 1024 * 1024;

export function failed(code: string, reason: string): ToolBodyResult {
  const message = redactToolText(reason);
  return { status: "failed", summary: message, modelOutput: [{ type: "text", text: message }], failure: { code, message, retryable: false } };
}

/** Read only the requested window, including a lookahead byte to avoid splitting UTF-8. */
export async function readLog(outputPath: string, since?: number) {
  const file = await open(outputPath, "r");
  try {
    const logSize = (await file.stat()).size;
    const offset = Math.max(0, Math.min(logSize, since ?? logSize - WINDOW));
    const bytes = Buffer.alloc(Math.min(logSize - offset, WINDOW + 1));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    let start = 0, end = Math.min(WINDOW, bytesRead);
    while (start < end && (bytes[start] & 0xc0) === 0x80) start++;
    while (end > start && end < bytesRead && (bytes[end] & 0xc0) === 0x80) end--;
    return { text: redactToolText(bytes.toString("utf8", start, end)), logSize, nextOffset: offset + end, outputPath };
  } finally { await file.close(); }
}

export function logPath(dataRoot: string, sessionId: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) throw new Error("Invalid Session id.");
  const directory = homePath(dataRoot, "sessions", sessionId, "pwsh-log");
  const taskId = "pwsh_" + randomUUID();
  return { directory, taskId, path: join(directory, taskId + ".log") };
}

export type Log = ReturnType<typeof logPath>;

/** Work is bounded by the Session's retained logs, never by its journal. */
export async function pruneLogs(directory: string, sessionId: string, host: BackgroundTaskHost, active: Pick<ReadonlySet<string>, "has">) {
  const entries = await readdir(directory);
  const logs = [];
  for (const name of entries) {
    if (!/^pwsh_[\da-f-]{36}\.log$/.test(name)) continue;
    const path = join(directory, name);
    const info = await stat(path).catch(() => undefined);
    if (info?.isFile()) logs.push({ path, id: name.slice(0, -4), size: info.size, mtime: info.mtimeMs });
  }
  let total = logs.reduce((n, log) => n + log.size, 0);
  for (const log of logs.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= SESSION_CAP) break;
    if (active.has(log.id)) continue;
    await rm(log.path, { force: true });
    await host.markPruned(sessionId, log.id);
    total -= log.size;
  }
}

/** Bound the summary by both path count and length, including both ends of each rename. */
function writebackNotice(writeback: SandboxResult["facts"]["writeback"]) {
  if (!writeback) return "";
  if (writeback.status === "discarded") return " File changes in the temporary copy were discarded. The workspace is unchanged.";
  const { skipped } = writeback;
  if (!skipped.length) return "";
  const short = (path: string) => path.length <= 160 ? path : path.slice(0, 78) + "…" + path.slice(-80);
  const paths = skipped.slice(0, 10).map(({ path, renamedTo, reason }) =>
    reason ? short(path) + " (" + reason + ")" : renamedTo ? short(path) + " → " + short(renamedTo) : short(path));
  const rest = skipped.length - paths.length;
  return redactToolText(" Skipped during writeback (deleted or renamed originals still exist): "
    + paths.join(", ") + (rest ? " and " + rest + " more." : "."));
}

export async function openOutput(log: Log) {
  await mkdir(log.directory, { recursive: true, mode: 0o700 });
  const file = await open(log.path, "wx", 0o600);
  const stream = file.createWriteStream();
  let head = "", tail = "", length = 0, writeError = "";
  const flushed = finished(stream).catch((error: Error) => { writeError = error.message; });
  const close = () => { stream.end(); return flushed; };
  return {
    close,
    async record(run: SandboxExecution, onChunk: (text: string) => void) {
      stream.once("error", () => run.terminate());
      run.onOutput(({ text }) => {
        if (length > DISK || stream.destroyed) return;
        const part = text.slice(0, DISK - length);
        length += text.length;
        head += part.slice(0, INLINE - head.length);
        tail = (tail + part).slice(-2_000);
        stream.write(part);
        onChunk(part);
        if (length > DISK) run.terminate();
      });
      const result = await run.result.catch((error: unknown): SandboxResult => ({
        outcome: { status: "prepare_failed", reasons: [String(error)] }, facts: { isolation: "none", cleanup: "ok" },
      }));
      const { facts, outcome, guard } = result;
      const restored = guard?.restored.map(path => "Restored " + path).join("\n") ?? "";
      if (restored && !stream.destroyed) stream.write("\n" + restored);
      await close();
      const exitCode = outcome.status === "prepare_failed" ? null : outcome.exitCode;
      const sandboxed = facts.isolation === "sandboxed";
      const notice = writebackNotice(facts.writeback);
      const failure = (code: string, message: string) => ({ code, message: redactToolText(message) + notice });
      const error = guard?.failed.length ? failure("SANDBOX_RESTORE_FAILED", "PowerShell sandbox restoration failed.")
        : facts.cleanup !== "ok" ? failure("SANDBOX_CLEANUP_FAILED", facts.cleanup.failed)
        : writeError ? failure("PWSH_OUTPUT_FAILED", writeError)
        : length > DISK ? failure("PWSH_OUTPUT_LIMIT", "PowerShell output exceeded 5 Mi characters. Process stopped.")
        : outcome.status === "prepare_failed" ? failure(sandboxed ? "SANDBOX_PREPARE_FAILED" : "PWSH_START_FAILED", outcome.reasons.join("\n"))
        : outcome.status === "timed_out" ? failure("PWSH_TIMEOUT", "PowerShell timed out.")
        : outcome.status === "cancelled" ? failure("TOOL_ABORTED", "PowerShell was stopped.")
        : exitCode !== 0 || outcome.signal ? failure("PWSH_EXIT_NONZERO", "PowerShell failed (exit " + (exitCode ?? outcome.signal) + ").")
        : undefined;
      const summary = (error?.message ?? "PowerShell completed (exit 0)." + notice)
        + (facts.isolation === "inherited" ? " (sandboxed=false, sandbox=inherited)" : "");
      const terminal: BackgroundTaskTerminal = {
        status: !error ? "completed" : error.code === "TOOL_ABORTED" ? "stopped" : "failed",
        summary, exitCode, body: redactToolText(tail + (restored ? "\n" + restored : "")),
      };
      return { terminal, error, head, restored, length, sandboxed };
    },
  };
}

type Result = Awaited<ReturnType<Awaited<ReturnType<typeof openOutput>>["record"]>>;

export async function foreground(result: Result, path: string, context: ToolExecutionContext): Promise<ToolBodyResult> {
  const { terminal, head, length, sandboxed, restored, error } = result;
  const text = redactToolText([terminal.summary, head, restored].filter(Boolean).join("\n"));
  const artifact = length > INLINE ? await context.createArtifact({ bytes: await readFile(path), mediaType: "text/plain" }) : undefined;
  return {
    status: error ? "failed" : "completed", summary: terminal.summary,
    modelOutput: [{ type: "text", text }, ...artifact ? [{ type: "artifact" as const, artifact, label: "PowerShell output" }] : []],
    detail: [{ label: "environment", value: { sandboxed } }],
    ...(artifact && { artifacts: [artifact] }),
    ...(error && { failure: { ...error, retryable: false } }),
  };
}
