import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCordisRoot, emitNotification } from "@actspace/cordis-adapter";
import { BrowserBridgeService } from "@actspace/tool-browser";
import { expect, it, vi } from "vitest";
import { installLocalServices } from "../local-services.js";

it("releases each browser turn on its own session's journal termination", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "browser-turn-"));
  const root = await createCordisRoot();
  try {
    const browser = new BrowserBridgeService({ dataRoot });
    const end = vi.spyOn(browser, "endTurn");
    installLocalServices(root.context, { add: () => () => {}, publish: () => {} }, {
      roots: { dataRoot, workspaceRoot: dataRoot, defaultWorkspaceRoot: dataRoot },
      listSessions: async () => [],
      local: { browser, homeDir: dataRoot },
    }, async () => dataRoot);
    const notify = (sessionId: string, type: string, reason?: string) =>
      emitNotification(root.context, "session/event", { type, data: { turnId: "shared", reason } }, { sessionId });
    notify("owner", "turn/start");
    notify("owner", "step/end");
    expect(end).not.toHaveBeenCalled();
    notify("fork", "turn/end", "aborted");
    notify("owner", "turn/end", "completed");
    notify("another", "turn/end", "failed");
    expect(end.mock.calls).toEqual([["fork", "shared"], ["owner", "shared"], ["another", "shared"]]);
  } finally {
    await root.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
