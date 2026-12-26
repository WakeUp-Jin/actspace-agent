import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setPriority } from "node:os";
import { createInterface } from "node:readline";
import { AGENT_COMMAND_NICE } from "@actspace/shared";
import type { EngineEvent, EngineId, EngineProcess, EngineStartOptions } from "./types.js";

export function record<T extends object = Record<string, unknown>>(value: unknown): T {
  return (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as T;
}
export function firstLine(value: unknown): string {
  return (
    (value instanceof Error ? value.message : String(value))
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() ?? "外部引擎运行失败"
  );
}
export async function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A consuming queue: only unread events are retained; work is proportional to new events. */
class EventQueue implements AsyncIterable<EngineEvent> {
  #items: EngineEvent[] = [];
  #head = 0;
  #waiters: Array<(value: IteratorResult<EngineEvent>) => void> = [];
  #ended = false;
  push(value: EngineEvent): void {
    if (this.#ended) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.#items.push(value);
  }
  end(): void {
    this.#ended = true;
    for (const waiter of this.#waiters) waiter({ value: undefined, done: true });
    this.#waiters = [];
  }
  [Symbol.asyncIterator](): AsyncIterator<EngineEvent> {
    return {
      next: () => {
        if (this.#head < this.#items.length) {
          const value = this.#items[this.#head++];
          if (this.#head === this.#items.length) {
            this.#items = [];
            this.#head = 0;
          }
          return Promise.resolve({ value, done: false });
        }
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };
export class WireProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<void>;
  dead = false;
  #stderr = "";
  #pending = new Map<string | number, Pending>();
  constructor(
    command: string,
    args: string[],
    opts: { cwd: string; env: NodeJS.ProcessEnv },
    onMessage: (message: Record<string, unknown>) => void,
    onExit: (error: string) => void,
  ) {
    this.child = spawn(command, args, { ...opts, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    // The engine starts its own shell commands; they inherit this, so they yield to the Host and the desktop like Bash does.
    if (this.child.pid !== undefined) {
      try { setPriority(this.child.pid, AGENT_COMMAND_NICE); } catch { /* Already gone, or the Host runs lower than this: keep what it has. */ }
    }
    this.child.stderr.setEncoding("utf8").on("data", (text: string) => {
      if (this.#stderr.length < 8192) this.#stderr += text.slice(0, 8192 - this.#stderr.length);
    });
    this.child.stdin.on("error", () => undefined);
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      let message: Record<string, unknown>;
      try {
        message = record(JSON.parse(line));
      } catch {
        return;
      }
      onMessage(message);
    });
    this.exited = new Promise((resolve) => {
      const finish = (fallback: string) => {
        if (this.dead) return;
        this.dead = true;
        const error = this.error(fallback);
        for (const pending of this.#pending.values()) pending.reject(new Error(error));
        this.#pending.clear();
        onExit(error);
        resolve();
      };
      this.child.once("error", (error) => finish(error.message));
      this.child.once("close", (code, signal) => finish(`外部引擎已退出（${signal ?? code}）`));
    });
  }
  error(fallback: string): string {
    return this.#stderr.trim() ? firstLine(this.#stderr) : firstLine(fallback);
  }
  write(value: unknown): void {
    if (this.dead || !this.child.stdin.writable) throw new Error(this.error("外部引擎进程已关闭"));
    this.child.stdin.write(`${JSON.stringify(value)}\n`);
  }
  request(id: string | number, frame: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.write(frame);
      } catch (error) {
        this.#pending.delete(id);
        reject(error);
      }
    });
  }
  settle(id: string | number, value: unknown, error?: unknown): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    if (error !== undefined) pending.reject(new Error(firstLine(record(error).message ?? error)));
    else pending.resolve(value);
  }
  kill(): Promise<void> {
    if (!this.dead) this.child.kill("SIGKILL");
    return this.exited;
  }
  async end(): Promise<void> {
    if (this.dead) return;
    this.child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2000);
        }),
      ]);
      if (!this.dead) await this.kill();
    } finally {
      clearTimeout(timer);
    }
  }
}

export abstract class DriverProcess implements EngineProcess {
  abstract readonly engine: EngineId;
  externalId = "";
  recordPath: string | undefined;
  readonly events = new EventQueue();
  protected wire!: WireProcess;
  protected active = false;
  protected interrupted = false;
  protected closing = false;
  protected calls = new Set<string>();
  #close: Promise<void> | undefined;
  protected constructor(protected readonly opts: EngineStartOptions) {}
  protected begin(): void {
    if (this.active) throw new Error("外部引擎的上一轮对话尚未结束");
    if (this.closing || this.wire.dead) throw new Error("外部引擎进程已关闭");
    this.active = true;
    this.interrupted = false;
  }
  protected requireActive(): void {
    if (!this.active || this.closing) throw new Error("外部引擎没有进行中的对话");
  }
  protected tool(callId: string, name: string, input: unknown): void {
    if (this.calls.has(callId)) return;
    this.calls.add(callId);
    this.events.push({ type: "tool-call", callId, name, input });
  }
  protected finish(outcome: "completed" | "interrupted" | "failed", error?: string): void {
    if (!this.active) return;
    this.active = false;
    this.calls.clear();
    this.events.push({ type: "turn-end", outcome, ...(error ? { error: firstLine(error) } : {}) });
  }
  protected exit(error: string): void {
    this.finish(this.interrupted || this.closing ? "interrupted" : "failed", error);
    this.events.end();
  }
  abstract send(text: string): Promise<void>;
  abstract steer(text: string): Promise<void>;
  abstract interrupt(): Promise<void>;
  abstract respond(requestId: string, decision: "allow" | "deny"): Promise<void>;
  close(): Promise<void> {
    this.#close ??= (async () => {
      const interrupt = this.interrupt().catch(() => undefined);
      this.closing = true;
      await this.wire.end();
      await interrupt;
    })();
    return this.#close;
  }
  abortStart(): Promise<void> {
    return this.wire.kill();
  }
}
