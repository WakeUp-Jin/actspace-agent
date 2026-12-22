import { engineCommandEnv } from "./engine-nvm.js";
import { DriverProcess, firstLine, record, WireProcess } from "./process.js";
import type { CodexItem, CodexMessage, CodexParams, CodexThreadResponse, CodexTurn } from "./protocol.js";
import type { EngineStartOptions } from "./types.js";

/** Tokenize a single shell command; compound commands/substitutions must be reviewed. */
function words(command: string): string[] | undefined {
  const result: string[] = [];
  let word = "",
    quote = "",
    present = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === "\\" && quote !== "'") {
      if (++i === command.length) return;
      word += command[i];
      present = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else {
        if (quote === '"' && (char === "$" || char === "`")) return;
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      present = true;
    } else if (char === "\n" || char === "\r") return;
    else if (/\s/.test(char)) {
      if (present) result.push(word);
      word = "";
      present = false;
    } else if (/[;&|<>$`()\n\r]/.test(char)) return;
    else {
      word += char;
      present = true;
    }
  }
  if (quote) return;
  if (present) result.push(word);
  return result;
}
export function autoAllowedCommand(command: unknown, prefixes: readonly string[]): boolean {
  let tokens =
    Array.isArray(command) && command.every((part) => typeof part === "string")
      ? (command as string[])
      : typeof command === "string"
        ? words(command)
        : undefined;
  if (!tokens?.length) return false;
  const executable = tokens[0].split(/[\\/]/).at(-1)!;
  if (["sh", "bash", "zsh", "dash", "fish"].includes(executable)) {
    if (tokens.length !== 3 || !/^-[a-z]*c[a-z]*$/.test(tokens[1])) return false;
    tokens = words(tokens[2]);
    if (!tokens?.length) return false;
  }
  return prefixes.some((prefix) => {
    const expected = words(prefix);
    return expected?.length && expected.every((part, index) => tokens?.[index] === part);
  });
}
const NON_TOOLS = new Set([
  "agentMessage",
  "userMessage",
  "reasoning",
  "plan",
  "contextCompaction",
  "enteredReviewMode",
  "exitedReviewMode",
]);
export class CodexProcess extends DriverProcess {
  readonly engine = "codex";
  #next = 0;
  #turnId: string | undefined;
  #starting: Promise<void> | undefined;
  #approvals = new Map<string, string | number>();
  #lastError: string | undefined;
  #model: string | undefined;
  constructor(command: string, opts: EngineStartOptions) {
    super(opts);
    this.wire = new WireProcess(
      command,
      ["app-server", "-c", "features.hooks=false"],
      { cwd: opts.cwd, env: engineCommandEnv(command, { ...process.env, ...opts.env }) },
      (message) => this.#line(message),
      (error) => this.exit(error),
    );
  }
  async initialize(thread = true): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "actspace", title: "ActSpace", version: "1" },
      capabilities: { experimentalApi: true },
    });
    this.wire.write({ jsonrpc: "2.0", method: "initialized" });
    if (!thread) return;
    const started = record<CodexThreadResponse>(
      await this.request(this.opts.resumeId ? "thread/resume" : "thread/start", {
        ...(this.opts.resumeId ? { threadId: this.opts.resumeId } : {}),
        cwd: this.opts.cwd,
        approvalPolicy: this.opts.permission === "full-access" ? "never" : "on-request",
        sandbox: this.opts.permission === "full-access" ? "danger-full-access" : "workspace-write",
        ...(this.opts.appendSystemPrompt ? { developerInstructions: this.opts.appendSystemPrompt } : {}),
        ...(!this.opts.resumeId ? { ephemeral: false } : {}),
      }),
    );
    const info = record<{ id?: string; path?: string }>(started.thread);
    if (typeof info.id !== "string" || !info.id) throw new Error("Codex 未返回会话编号");
    this.externalId = info.id;
    this.recordPath = typeof info.path === "string" ? info.path : undefined;
    this.#model = started.model;
  }
  request(method: string, params: unknown): Promise<unknown> {
    const id = ++this.#next;
    return this.wire.request(id, { jsonrpc: "2.0", id, method, params });
  }
  async send(text: string): Promise<void> {
    this.begin();
    this.#turnId = undefined;
    this.#lastError = undefined;
    const starting = (async () => {
      try {
        const response = record<{ turn?: CodexTurn }>(
          await this.request("turn/start", {
            threadId: this.externalId,
            input: [{ type: "text", text, text_elements: [] }],
            ...(this.opts.model ? { model: this.opts.model } : {}),
            ...(this.opts.effort ? { effort: this.opts.effort } : {}),
          }),
        );
        const id = record<CodexTurn>(response.turn).id;
        if (typeof id !== "string") throw new Error("Codex 未返回对话编号");
        if (this.active) this.#turnId = id;
      } catch (error) {
        this.finish("failed", firstLine(error));
        throw error;
      }
    })();
    this.#starting = starting;
    try {
      await starting;
    } finally {
      if (this.#starting === starting) this.#starting = undefined;
    }
  }
  async steer(text: string): Promise<void> {
    this.requireActive();
    await this.#starting;
    this.requireActive();
    await this.request("turn/steer", {
      threadId: this.externalId,
      expectedTurnId: this.#turnId,
      input: [{ type: "text", text, text_elements: [] }],
    });
  }
  async interrupt(): Promise<void> {
    if (!this.active || this.wire.dead) return;
    this.interrupted = true;
    await this.#starting;
    if (this.active && this.#turnId && !this.wire.dead)
      await this.request("turn/interrupt", { threadId: this.externalId, turnId: this.#turnId });
  }
  async respond(requestId: string, decision: "allow" | "deny"): Promise<void> {
    const id = this.#approvals.get(requestId);
    if (id === undefined) throw new Error("审批请求已结束或不存在");
    this.#approvals.delete(requestId);
    this.wire.write({ jsonrpc: "2.0", id, result: { decision: decision === "allow" ? "accept" : "decline" } });
  }
  // Parsing cost is proportional to the incoming item, with only this turn's call ids retained.
  #line(raw: Record<string, unknown>): void {
    const message = record<CodexMessage>(raw);
    if (message.id !== undefined && typeof message.method === "string") {
      this.#serverRequest({ ...message, id: message.id, method: message.method });
      return;
    }
    if (message.id !== undefined) {
      this.wire.settle(message.id, message.result, message.error);
      return;
    }
    const params = record<CodexParams>(message.params);
    if (
      !this.active ||
      (params.threadId && params.threadId !== this.externalId) ||
      (this.#turnId && params.turnId && params.turnId !== this.#turnId)
    )
      return;
    const item = record<CodexItem>(params.item);
    if (message.method === "turn/started") this.#turnId = record<CodexTurn>(params.turn).id;
    else if (message.method === "item/agentMessage/delta")
      this.events.push({ type: "text-delta", messageKey: params.itemId, delta: params.delta });
    else if (message.method === "item/started" && !NON_TOOLS.has(item.type)) this.tool(item.id, item.type, item);
    else if (message.method === "item/completed") {
      if (item.type === "agentMessage")
        this.events.push({ type: "assistant-text", messageKey: item.id, text: item.text ?? "" });
      else if (!NON_TOOLS.has(item.type)) {
        this.tool(item.id, item.type, item);
        const output = item.aggregatedOutput ?? item.output ?? item.result ?? item.content ?? item.changes ?? item;
        this.events.push({
          type: "tool-result",
          callId: item.id,
          ok:
            !["failed", "declined", "cancelled"].includes(item.status ?? "") &&
            !item.error &&
            (item.exitCode === undefined || item.exitCode === null || item.exitCode === 0),
          output: typeof output === "string" ? output : JSON.stringify(output),
        });
      }
    } else if (message.method === "thread/tokenUsage/updated") {
      const usage = record<{ inputTokens?: number; outputTokens?: number; cachedInputTokens?: number }>(
        record<{ last?: unknown }>(params.tokenUsage).last,
      );
      this.events.push({
        type: "usage",
        ...(this.opts.model || this.#model ? { model: this.opts.model || this.#model } : {}),
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        cacheReadTokens: usage.cachedInputTokens ?? 0,
      });
    } else if (message.method === "error" && !params.willRetry)
      this.#lastError = record<{ message?: string }>(params.error).message;
    else if (message.method === "turn/completed") {
      const turn = record<CodexTurn>(params.turn);
      if (this.#turnId && turn.id && this.#turnId !== turn.id) return;
      const outcome =
        turn.status === "completed" ? "completed" : turn.status === "interrupted" ? "interrupted" : "failed";
      this.finish(
        outcome,
        outcome === "failed"
          ? (record<{ message?: string }>(turn.error).message ?? this.#lastError ?? "Codex 对话失败")
          : undefined,
      );
      this.#turnId = undefined;
      this.#approvals.clear();
    }
  }
  #serverRequest(message: CodexMessage & { id: string | number; method: string }): void {
    const params = record<CodexParams>(message.params);
    const command = message.method === "item/commandExecution/requestApproval";
    const file = message.method === "item/fileChange/requestApproval";
    if ((!command && !file) || !this.active || (params.threadId && params.threadId !== this.externalId)) {
      this.wire.write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "ActSpace 不支持此请求" } });
      return;
    }
    if (command && autoAllowedCommand(params.command, this.opts.autoAllowCommandPrefixes ?? [])) {
      this.wire.write({ jsonrpc: "2.0", id: message.id, result: { decision: "accept" } });
      return;
    }
    const callId = params.itemId;
    if (callId) this.tool(callId, command ? "commandExecution" : "fileChange", params);
    const requestId = String(message.id);
    this.#approvals.set(requestId, message.id);
    this.events.push({
      type: "approval",
      requestId,
      ...(callId ? { callId } : {}),
      kind: command ? "command" : "file-change",
      name: command ? "commandExecution" : "fileChange",
      input: params,
    });
  }
}
