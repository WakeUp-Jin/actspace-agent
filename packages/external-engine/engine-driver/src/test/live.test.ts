import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { detectEngine, startEngine, type EngineEvent } from "../index.js";

const live = process.env.ACTSPACE_ENGINE_LIVE === "1" ? it : it.skip;
for (const engine of ["claude-code", "codex"] as const)
  for (const steer of [false, true])
    live(
      `${engine} live ${steer ? "with steer" : "OK"}, usage and record file, hooks disabled`,
      async () => {
        expect(await detectEngine(engine)).toMatchObject({ available: true });
        const cwd = await mkdtemp(join(tmpdir(), "actspace-engine-live-"));
        const p = await startEngine(engine, { cwd, permission: "full-access" });
        const events: EngineEvent[] = [];
        try {
          await p.send("只回复 OK。不要使用任何工具或命令，不要操作文件。");
          if (steer) await p.steer("补充：仍然只回复 OK。不要使用任何工具或命令。");
          for await (const event of p.events) {
            events.push(event);
            if (event.type === "turn-end") break;
          }
          expect(events.at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
          expect(events.some((e) => e.type === "assistant-text" && e.text.includes("OK"))).toBe(true);
          expect(events.some((e) => e.type === "usage" && e.inputTokens > 0 && e.outputTokens > 0)).toBe(true);
          for (const delta of events.filter((e) => e.type === "text-delta"))
            expect(events.some((e) => e.type === "assistant-text" && e.messageKey === delta.messageKey)).toBe(true);
          expect(p.recordPath).toBeTruthy();
          await p.close();
          await access(p.recordPath!);
          console.info(
            JSON.stringify({
              engine,
              steer,
              externalId: p.externalId,
              recordPath: p.recordPath,
              events: events.map((e) => e.type),
              usage: events.filter((e) => e.type === "usage"),
              hooks: engine === "codex" ? "-c features.hooks=false" : '--settings {"disableAllHooks":true}',
            }),
          );
        } finally {
          await p.close();
          await rm(cwd, { recursive: true, force: true });
        }
      },
      120_000,
    );
