import type { ContextTextGetter, SpaceBoardService, SpaceService } from "@actspace/shared";
import { actspaceCommandManual, renderBoardNotices, renderSpaceContext, workerRoleTextForCommands } from "@actspace/tool-space";
import type { EnginePrompt } from "./types.js";

export type EnginePromptPorts = {
  readonly spaces: Pick<SpaceService, "sessionContext">;
  readonly board: Pick<SpaceBoardService, "read" | "noticeDigest">;
  readonly getText?: ContextTextGetter;
};

const ROLE_TEXT_ID = "system/space/worker-commands";
const MANUAL_TEXT_ID = "system/space/actspace-command-manual";
/** 每个 Space 会话上次给过的看板通知文字：内容没变就不再给。重启后多给一次。 */
const givenNotices = new Map<string, string>();
const BOARD_READ = new Set<string>();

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
  const info = ports.spaces.sessionContext(sessionId);
  if (info === undefined || info.archived) return { commands: false };
  const system = [
    text(ports.getText, ROLE_TEXT_ID, workerRoleTextForCommands),
    text(ports.getText, MANUAL_TEXT_ID, actspaceCommandManual),
    renderSpaceContext(info, ports.getText),
  ].join("\n\n");
  if (!BOARD_READ.has(info.spaceId)) {
    await ports.board.read(info.spaceId);
    BOARD_READ.add(info.spaceId);
  }
  const notices = renderBoardNotices(ports.board.noticeDigest(info.spaceId), info, ports.getText);
  const changed = notices !== undefined && givenNotices.get(sessionId) !== notices;
  if (changed) givenNotices.set(sessionId, notices);
  return { commands: true, system, ...(changed ? { notices } : {}) };
}

export function forgetGivenNotices(): void { givenNotices.clear(); BOARD_READ.clear(); }
