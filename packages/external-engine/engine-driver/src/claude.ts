import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { engineCommandEnv } from "./engine-nvm.js";
import { DriverProcess, firstLine, record, WireProcess } from "./process.js";
import type {
  ClaudeAssistant,
  ClaudeBlock,
  ClaudeEvent,
  ClaudeMessage,
  ClaudeModelInfo,
  ClaudeRequest,
  ClaudeResponse,
  ClaudeUsage,
} from "./protocol.js";
import type { EngineEvent, EngineModelOption, EngineStartOptions } from "./types.js";

/** 有没确认的 steer 时，`result` 之后等 CLI 的 `system init`（实测 15 ms 内到）的时间。 */
const STEER_SETTLE_MS = 400;

export function claudeRecordPath(cwd: string, sessionId: string, home = homedir()): string {
  let path = resolve(cwd);
  try {
    path = realpathSync(path);
  } catch {
    /* Same encoding for directories not created yet. */
  }
  return join(home, ".claude", "projects", path.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}
/**
 * 从握手回包的 `models` 取可选模型。跳过 CLI 自己的 `default`（界面有「默认」）；
 * 名字取说明里「·」前那段（如「Opus 5.5」），没有就用显示名。
 */
export function claudeModels(initInfo: unknown): EngineModelOption[] {
  const listed = record<{ models?: unknown }>(initInfo).models;
  const models: EngineModelOption[] = [];
  for (const raw of Array.isArray(listed) ? listed : []) {
    const model = record<ClaudeModelInfo>(raw);
    if (typeof model.value !== "string" || !model.value || model.value === "default") continue;
    const named = typeof model.description === "string" ? model.description.split(" · ")[0]?.trim() : "";
    models.push({
      id: model.value,
      label: named || (typeof model.displayName === "string" && model.displayName) || model.value,
      efforts:
        model.supportsEffort === false
          ? []
          : (Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : []).filter(
              (effort): effort is string => typeof effort === "string",
            ),
    });
  }
  return models;
}
export class ClaudeProcess extends DriverProcess {
  readonly engine = "claude-code";
  #next = 0;
  #messageId = "";
  #thinking = "";
  #usage: Extract<EngineEvent, { type: "usage" }> | undefined;
  #approvals = new Map<string, unknown>();
  #texts = new Set<string>();
  /** 这一轮里发给 CLI 的 steer 还没有确认被当成输入的条数。 */
  #steers = 0;
  /** `result` 已到、因还有没确认的 steer 而暂缓结束这一轮时的等待。 */
  #held: { readonly timer: NodeJS.Timeout; readonly outcome: "completed" | "failed"; readonly error: string | undefined } | undefined;
  constructor(command: string, opts: EngineStartOptions) {
    super(opts);
    this.externalId = opts.resumeId ?? randomUUID();
    this.recordPath = claudeRecordPath(opts.cwd, this.externalId, opts.env?.HOME);
    if (opts.env?.CLAUDE_CONFIG_DIR)
      this.recordPath = join(
        opts.env.CLAUDE_CONFIG_DIR,
        "projects",
        this.recordPath.split(/[\\/]/).at(-2)!,
        `${this.externalId}.jsonl`,
      );
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--settings",
      '{"disableAllHooks":true}',
      opts.resumeId ? "--resume" : "--session-id",
      this.externalId,
      ...(opts.permission === "full-access"
        ? ["--dangerously-skip-permissions"]
        : ["--permission-prompt-tool", "stdio"]),
      ...(opts.appendSystemPrompt ? ["--append-system-prompt", opts.appendSystemPrompt] : []),
      ...(opts.model ? ["--model", opts.model] : []),
      ...(opts.effort ? ["--effort", opts.effort] : []),
      ...(opts.autoAllowCommandPrefixes ?? []).flatMap((prefix) => ["--allowedTools", `Bash(${prefix}:*)`]),
    ];
    this.wire = new WireProcess(
      command,
      args,
      { cwd: opts.cwd, env: engineCommandEnv(command, { ...process.env, ...opts.env }) },
      (message) => this.#line(message),
      (error) => this.exit(error),
    );
  }
  /** 握手回包；里面的 `models` 是这个账号能用的模型。 */
  initInfo: unknown;
  async initialize(): Promise<void> {
    this.initInfo = await this.#control({ subtype: "initialize" });
  }
  async send(text: string): Promise<void> {
    this.begin();
    this.#steers = 0;
    try {
      this.#user(text);
    } catch (error) {
      this.finish("failed", firstLine(error));
      throw error;
    }
  }
  async steer(text: string): Promise<void> {
    this.requireActive();
    this.#user(text);
    this.#steers += 1;
  }
  async interrupt(): Promise<void> {
    if (!this.active || this.wire.dead) return;
    this.interrupted = true;
    this.#endHeld();
    await this.#control({ subtype: "interrupt" });
  }
  async respond(requestId: string, decision: "allow" | "deny"): Promise<void> {
    if (!this.#approvals.has(requestId)) throw new Error("审批请求已结束或不存在");
    const input = this.#approvals.get(requestId);
    this.#approvals.delete(requestId);
    this.wire.write({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response:
          decision === "allow"
            ? { behavior: "allow", updatedInput: input }
            : { behavior: "deny", message: "ActSpace 拒绝了这次操作" },
      },
    });
  }
  #control(request: unknown): Promise<unknown> {
    const id = `actspace-${++this.#next}`;
    return this.wire.request(id, { type: "control_request", request_id: id, request });
  }
  #user(text: string): void {
    this.wire.write({
      type: "user",
      session_id: this.externalId,
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    });
  }
  #flushUsage(): void {
    if (this.#usage) this.events.push(this.#usage);
    this.#usage = undefined;
  }
  // Each line touches only its own blocks and the current model response, never past turns.
  #line(raw: Record<string, unknown>): void {
    const message = record<ClaudeMessage>(raw);
    if (message.type === "control_response") {
      const response = record<ClaudeResponse>(message.response);
      this.wire.settle(
        response.request_id,
        response.response,
        response.subtype === "error" ? response.error : undefined,
      );
      return;
    }
    if (message.type === "control_request") {
      const request = record<ClaudeRequest>(message.request);
      if (request.subtype !== "can_use_tool" || !this.active) {
        this.wire.write({
          type: "control_response",
          response: { subtype: "error", request_id: message.request_id, error: "ActSpace 不支持此请求" },
        });
        return;
      }
      const callId = request.tool_use_id ?? message.request_id;
      const name = request.tool_name ?? "tool";
      this.tool(callId, name, request.input);
      this.#approvals.set(message.request_id, request.input);
      this.events.push({
        type: "approval",
        requestId: message.request_id,
        callId,
        kind:
          name === "Bash"
            ? "command"
            : ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)
              ? "file-change"
              : "tool",
        name,
        input: request.input,
      });
      return;
    }
    // Subagent messages have their own result frames and cannot end the parent's turn.
    if (!this.active || message.parent_tool_use_id) return;
    if (message.type === "system") {
      // 暂缓结束时收到 init：CLI 开始处理排在后面的 steer，这一轮还没完。
      if (message.subtype === "init" && this.#held) {
        clearTimeout(this.#held.timer);
        this.#held = undefined;
        this.#steers = Math.max(0, this.#steers - 1);
      }
      return;
    }
    if (message.type === "stream_event") {
      const event = record<ClaudeEvent>(message.event);
      if (event.type === "message_start") {
        this.#flushUsage();
        this.#messageId = record<ClaudeAssistant>(event.message).id ?? randomUUID();
        this.#thinking = "";
      } else if (event.type === "content_block_start" && record<ClaudeBlock>(event.content_block).type === "text") {
        const indexes = this.#streamTextIndexes.get(this.#messageId) ?? [];
        indexes.push(event.index ?? 0);
        this.#streamTextIndexes.set(this.#messageId, indexes);
      } else if (
        event.type === "content_block_delta" &&
        record<{ type: string; text: string }>(event.delta).type === "text_delta"
      ) {
        this.events.push({
          type: "text-delta",
          messageKey: `${this.#messageId}:${event.index ?? 0}`,
          delta: record<{ text: string }>(event.delta).text,
        });
      } else if (
        event.type === "message_delta" &&
        this.#usage &&
        typeof record<ClaudeUsage>(event.usage).output_tokens === "number"
      ) {
        this.#usage.outputTokens = record<ClaudeUsage>(event.usage).output_tokens!;
      } else if (event.type === "message_stop") this.#flushUsage();
    } else if (message.type === "assistant") {
      const assistant = record<ClaudeAssistant>(message.message);
      const id = assistant.id ?? this.#messageId;
      const blocks: ClaudeBlock[] = Array.isArray(assistant.content) ? assistant.content : [];
      this.#thinking += blocks
        .filter((block) => block.type === "thinking" && block.thinking)
        .map((block) => block.thinking)
        .join("\n");
      for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        if (block.type === "text" && block.text) {
          // Claude emits one assistant frame per block; stream indexes are global within the message.
          const key = `${id}:${this.#textIndex(id, index)}`;
          if (!this.#texts.has(key)) {
            this.#texts.add(key);
            this.events.push({
              type: "assistant-text",
              messageKey: key,
              text: block.text,
              ...(this.#thinking ? { thinking: this.#thinking } : {}),
            });
          }
        } else if (block.type === "tool_use") this.tool(block.id, block.name, block.input);
      }
      const usage = record<ClaudeUsage>(assistant.usage);
      this.#usage = {
        type: "usage",
        ...(assistant.model ? { model: assistant.model } : {}),
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      };
    } else if (message.type === "user") {
      const blocks = record<ClaudeAssistant>(message.message).content;
      if (!Array.isArray(blocks)) return;
      for (const block of blocks) {
        if (block.type !== "tool_result") continue;
        const output =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((part: ClaudeBlock) => part.text ?? JSON.stringify(part)).join("\n")
              : JSON.stringify(block.content ?? "");
        this.tool(block.tool_use_id, "tool", {});
        this.events.push({ type: "tool-result", callId: block.tool_use_id, ok: !block.is_error, output });
      }
    } else if (message.type === "result") {
      this.#flushUsage();
      const error =
        Array.isArray(message.errors) && message.errors.length
          ? message.errors.join("\n")
          : message.result || message.subtype;
      this.#approvals.clear();
      this.#texts.clear();
      this.#streamTextIndexes.clear();
      this.#thinking = "";
      const outcome = message.is_error ? "failed" : "completed";
      const failure = message.is_error ? firstLine(error) : undefined;
      // Claude Code 把运行中收到的 steer 排队：只有在工具边界之前到的才并进当前回复，之后到的会在 `result` 之后当成
      // 下一次输入另起一段（先发 `system init`）。有没确认的 steer 时先等 init，等到了就是同一轮的后半段，没等到才结束。
      if (this.#steers > 0 && !this.interrupted && !this.closing) {
        this.#held = {
          outcome, error: failure,
          timer: setTimeout(() => {
            this.#held = undefined;
            this.#steers = 0;
            this.finish(outcome, failure);
          }, STEER_SETTLE_MS),
        };
        return;
      }
      this.#steers = 0;
      this.finish(this.interrupted ? "interrupted" : outcome, outcome === "failed" && !this.interrupted ? failure : undefined);
    }
  }
  #endHeld(): void {
    const held = this.#held;
    if (!held) return;
    clearTimeout(held.timer);
    this.#held = undefined;
    this.#steers = 0;
    this.finish(this.interrupted ? "interrupted" : held.outcome, held.outcome === "failed" && !this.interrupted ? held.error : undefined);
  }
  #streamTextIndexes = new Map<string, number[]>();
  #textIndex(id: string, fallback: number): number {
    const indexes = this.#streamTextIndexes.get(id);
    return indexes?.shift() ?? fallback;
  }
}
