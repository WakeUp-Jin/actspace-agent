import { describe, expect, it } from "vitest";
import {
  AGENT_ID_PREFIX,
  BASE_AGENT_ID,
  BoardPermissionError,
  SPACE_SERVICE_IDS,
  SpaceNotImplementedError,
  SpaceServiceError,
  homePath,
  isAgentId,
  isSpaceId,
  notImplemented,
  notImplementedService,
} from "../index";

describe("space common vocabulary", () => {
  it("recognises agent and space ids by prefix", () => {
    expect(BASE_AGENT_ID).toBe("main");
    expect(isAgentId(`${AGENT_ID_PREFIX}abc`)).toBe(true);
    expect(isAgentId("agt_")).toBe(false);
    expect(isAgentId("main")).toBe(false);
    expect(isSpaceId("spc_abc")).toBe(true);
    expect(isSpaceId("agt_abc")).toBe(false);
  });

  it("keeps service ids unique", () => {
    const ids = Object.values(SPACE_SERVICE_IDS);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds agents and spaces paths from the home layout", () => {
    expect(homePath("/h", "agents", "agt_x", "agent.json")).toBe("/h/agents/agt_x/agent.json");
    expect(homePath("/h", "spaces", "spc_x", "board.jsonl")).toBe("/h/spaces/spc_x/board.jsonl");
  });

  it("reports unimplemented methods with a stable code and a Chinese message", () => {
    expect(() => notImplemented("RosterService.list")).toThrow(SpaceNotImplementedError);
    try {
      notImplemented("RosterService.list");
    } catch (error) {
      expect(error).toBeInstanceOf(SpaceServiceError);
      expect((error as SpaceServiceError).code).toBe("NOT_IMPLEMENTED");
      expect((error as Error).message).toBe("还没实现：RosterService.list");
    }
  });

  it("carries the denied action on board permission errors", () => {
    const error = new BoardPermissionError("add-task", "只有协调 Agent 能派活。");
    expect(error).toBeInstanceOf(SpaceServiceError);
    expect(error.code).toBe("BOARD_PERMISSION_DENIED");
    expect(error.action).toBe("add-task");
  });

  it("builds a skeleton service whose methods reject or throw, with implemented ones kept", async () => {
    type Service = { load(id: string): Promise<string>; peek(id: string): string | undefined; observe(): () => void };
    const service = notImplementedService<Service>("demo", { load: "async", peek: "sync", observe: "sync" }, { observe: () => () => undefined });
    await expect(service.load("a")).rejects.toThrow("还没实现：demo.load");
    expect(() => service.peek("a")).toThrow("还没实现：demo.peek");
    expect(service.observe()()).toBeUndefined();
  });
});
