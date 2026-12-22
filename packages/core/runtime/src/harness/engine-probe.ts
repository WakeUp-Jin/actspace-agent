import { execFile } from "node:child_process";
import { createEngineDetector, engineCommandEnv, type EngineDetector, type EngineId } from "@actspace/engine-driver";

function signedIn(engine: EngineId, command: string) {
  return new Promise<boolean>(resolve => {
    const args = engine === "codex" ? ["login", "status"] : ["auth", "status", "--json"];
    const env = engineCommandEnv(command, process.env);
    execFile(command, args, { env, windowsHide: true, timeout: 4000, maxBuffer: 65536, encoding: "utf8" }, (error, stdout) => {
      if (error) return resolve(false);
      if (engine === "codex") return resolve(true);
      try { resolve(JSON.parse(stdout).loggedIn === true); } catch { resolve(false); }
    });
  });
}

/** Local status only. Never start a model turn to test availability, or propagate CLI output. */
export function engineProbe(detector: EngineDetector = createEngineDetector(), login = signedIn) {
  const inflight = new Map<string, Promise<boolean>>();
  return async (engine: EngineId) => {
    const status = await detector.detect(engine).catch(() => undefined);
    if (!status?.available || !status.command) return false;
    const key = engine + "\0" + status.command;
    const active = inflight.get(key);
    if (active) return active;
    const pending = login(engine, status.command).catch(() => false).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  };
}
