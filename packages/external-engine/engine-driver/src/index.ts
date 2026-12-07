import { ClaudeProcess } from "./claude.js";
import { CodexProcess } from "./codex.js";
import { detectEngine } from "./detect.js";
import { firstLine, record, withTimeout } from "./process.js";
import type { CodexModelResponse } from "./protocol.js";
import {
  EngineStartError,
  type EngineId,
  type EngineModelOption,
  type EngineProcess,
  type EngineStartOptions,
} from "./types.js";
export * from "./types.js";
export { createEngineDetector, detectEngine, type EngineDetector } from "./detect.js";
export { claudeRecordPath } from "./claude.js";

export async function startEngine(engine: EngineId, opts: EngineStartOptions): Promise<EngineProcess> {
  const availability = opts.command
    ? { command: opts.command, reason: undefined }
    : await detectEngine(engine, opts.env ? { env: { ...process.env, ...opts.env } } : undefined);
  if (!availability.command) throw new EngineStartError(availability.reason);
  const driver =
    engine === "claude-code"
      ? new ClaudeProcess(availability.command, opts)
      : new CodexProcess(availability.command, opts);
  try {
    await withTimeout(driver.initialize(), 15_000, "外部引擎在 15 秒内没有就绪");
    return driver;
  } catch (error) {
    await driver.abortStart();
    throw new EngineStartError(firstLine(error));
  }
}
const CLAUDE_MODELS: readonly EngineModelOption[] = Object.freeze(
  ["fable", "opus", "sonnet"].map((id) =>
    Object.freeze({ id, label: id, efforts: Object.freeze(["low", "medium", "high", "xhigh", "max"]) }),
  ),
);
export function listModels(
  engine: EngineId,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<readonly EngineModelOption[]> {
  if (engine === "claude-code") return Promise.resolve(CLAUDE_MODELS);
  return codexModels(opts);
}
async function codexModels(opts: { env?: NodeJS.ProcessEnv }): Promise<readonly EngineModelOption[]> {
  let driver: CodexProcess | undefined;
  let cancelled = false;
  try {
    return await withTimeout(
      (async () => {
        const availability = await detectEngine("codex", opts);
        if (!availability.command || cancelled) return [];
        const env = Object.fromEntries(
          Object.entries(opts.env ?? {}).filter((pair): pair is [string, string] => pair[1] !== undefined),
        );
        driver = new CodexProcess(availability.command, { cwd: process.cwd(), permission: "ask", env });
        await driver.initialize(false);
        const models: EngineModelOption[] = [];
        let cursor: string | undefined;
        do {
          const response = record<CodexModelResponse>(
            await driver.request("model/list", { ...(cursor ? { cursor } : {}) }),
          );
          for (const model of Array.isArray(response.data) ? response.data : []) {
            if (typeof model.id !== "string") continue;
            models.push({
              id: model.model ?? model.id,
              label: model.displayName ?? model.id,
              efforts: (model.supportedReasoningEfforts ?? []).map(
                (effort: { reasoningEffort: string }) => effort.reasoningEffort,
              ),
              ...(model.defaultReasoningEffort ? { defaultEffort: model.defaultReasoningEffort } : {}),
            });
          }
          cursor = response.nextCursor || undefined;
        } while (cursor);
        return models;
      })(),
      10_000,
      "Codex 模型列表请求超时",
    );
  } catch {
    return [];
  } finally {
    cancelled = true;
    if (driver) await driver.abortStart();
  }
}
