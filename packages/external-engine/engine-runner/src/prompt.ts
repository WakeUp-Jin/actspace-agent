import type { ContextTextGetter, SpaceBoardService, SpaceService } from "@actspace/shared";
import { actspaceCommandManual, renderBoardNotices, renderSpaceContext, workerRoleTextForCommands } from "@actspace/tool-space";
import type { EnginePrompt } from "./types.js";

export type EnginePromptPorts = {
  readonly spaces: Pick<SpaceService, "sessionContext" | "syncInstructions">;
  readonly board: Pick<SpaceBoardService, "read" | "noticeDigest">;
  readonly getText?: ContextTextGetter;
  /** 由调用方（插件）持有，见 `createEnginePromptState`。 */
  readonly state: EnginePromptState;
};

/**
 * 「给过什么」的记录：每个 Space 会话上次给过的看板通知文字（内容没变就不再给）、读过看板的 Space。
 * 不放在模块里：Harness 里的插件副本会得到另一份模块，由插件持有这份状态，副本和原件才不会各记各的。重启后多给一次。
 */
export type EnginePromptState = {
  readonly givenNotices: Map<string, string>;
  readonly boardRead: Set<string>;
};
export function createEnginePromptState(): EnginePromptState {
  return { givenNotices: new Map(), boardRead: new Set() };
}

const ROLE_TEXT_ID = "system/space/worker-commands";
const MANUAL_TEXT_ID = "system/space/actspace-command-manual";

function text(getText: ContextTextGetter | undefined, id: string, fallback: () => string): string {
  if (getText) {
    try {
      const value = getText(id, {});
      if (typeof value === "string" && value.length > 0) return value;
    } catch { /* 没登记就用导出的那份 */ }
  }
  return fallback();
}

/**
 * 给引擎的提示（规范第 9 节）：在一个活着的 Space 里，角色、命令手册、Space 说明追加到系统提示后面；
 * 看板通知放在输入前面，内容变了才给。单独聊和插件形式不走这里（`commands: false`）。
 */
export async function buildEnginePrompt(sessionId: string, ports: EnginePromptPorts): Promise<EnginePrompt> {
  // 引擎不走本机的规则链：Space 指令随这段提示给它，所以这里先重读一次指令文件（最多 64 KB）。
  const spaceId = ports.spaces.sessionContext(sessionId)?.spaceId;
  if (spaceId !== undefined) await ports.spaces.syncInstructions(spaceId);
  const info = ports.spaces.sessionContext(sessionId);
  if (info === undefined || info.archived) return { commands: false };
  const system = [
    text(ports.getText, ROLE_TEXT_ID, workerRoleTextForCommands),
    text(ports.getText, MANUAL_TEXT_ID, actspaceCommandManual),
    renderSpaceContext(info, ports.getText),
  ].join("\n\n");
  if (!ports.state.boardRead.has(info.spaceId)) {
    await ports.board.read(info.spaceId);
    ports.state.boardRead.add(info.spaceId);
  }
  const notices = renderBoardNotices(ports.board.noticeDigest(info.spaceId), info, ports.getText);
  const changed = notices !== undefined && ports.state.givenNotices.get(sessionId) !== notices;
  if (changed) ports.state.givenNotices.set(sessionId, notices);
  return { commands: true, system, ...(changed ? { notices } : {}) };
}

