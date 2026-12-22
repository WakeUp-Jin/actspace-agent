import { ClaudeProcess, claudeModels } from "./claude.js";
import { CodexProcess } from "./codex.js";
import { detectEngine, detectEngineCapabilities } from "./detect.js";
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
export { engineCommandEnv, engineCommandEnv as codexCommandEnv } from "./engine-nvm.js";
export { watchEnginePath } from "./engine-paths.js";
export { checkEngineCommand, inspectEnginePath, createEngineDetector, detectEngine, detectEngineCapabilities, type EngineDetector } from "./detect.js";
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
/** 引擎账号能用的模型：临时起一个 CLI 进程问一次就关掉，10 秒内拿不到返回空列表。 */
export function listModels(
  engine: EngineId,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<readonly EngineModelOption[]> {
  return engine === "claude-code" ? claudeListModels(opts) : codexModels(opts);
}
/** Claude Code 没有列模型的命令；stream-json 握手（`initialize`）的回包里带着，握手不调模型、不留会话记录。 */
async function claudeListModels(opts: { env?: NodeJS.ProcessEnv }): Promise<readonly EngineModelOption[]> {
  let driver: ClaudeProcess | undefined;
  let cancelled = false;
  try {
    return await withTimeout(
      (async () => {
        const availability = await detectEngine("claude-code", opts);
        if (!availability.command || cancelled) return [];
        driver = new ClaudeProcess(availability.command, { cwd: process.cwd(), permission: "ask", env: definedEnv(opts.env) });
        await driver.initialize();
        return claudeModels(driver.initInfo);
      })(),
      10_000,
      "Claude Code 模型列表请求超时",
    );
  } catch {
    return [];
  } finally {
    cancelled = true;
    if (driver) await driver.abortStart();
  }
}
function definedEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(env ?? {}).filter((pair): pair is [string, string] => pair[1] !== undefined));
}
async function codexModels(opts: { env?: NodeJS.ProcessEnv }): Promise<readonly EngineModelOption[]> {
  let driver: CodexProcess | undefined;
  let cancelled = false;
  try {
    return await withTimeout(
      (async () => {
        const availability = await detectEngine("codex", opts);
        if (!availability.command || cancelled) return [];
        driver = new CodexProcess(availability.command, { cwd: process.cwd(), permission: "ask", env: definedEnv(opts.env) });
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

import { install, choice, type Registry } from "@actspace/host-methods";
export function registerEngineMethods(registry: Registry, engineRunnable: (engine: EngineId) => Promise<boolean>) {
  const schema = {engine:choice("claude-code","codex")};
  return install(registry,on=>{
    on("engines.detect",schema,({engine})=>detectEngineCapabilities(engine,{engineRunnable}));
    on("engines.models",schema,async ({engine})=>{
      try { return (await listModels(engine)).map(({id,label,efforts,defaultEffort})=>({id,label,efforts:[...efforts],defaultEffort})); }
      catch { return []; }
    });
  });
}
