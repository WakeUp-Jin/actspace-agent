import { execFile } from "node:child_process";
import { codexCommandEnv, createEngineDetector, type EngineDetector, type EngineId } from "@actspace/engine-driver";

function signedIn(engine: EngineId, command: string) {
  return new Promise<boolean>(resolve => {
    const args = engine === "codex" ? ["login", "status"] : ["auth", "status", "--json"];
    const env = engine === "codex" ? codexCommandEnv(command, process.env) : process.env;
    execFile(command, args, { env, windowsHide: true, timeout: 4000, maxBuffer: 65536, encoding: "utf8" }, (error, stdout) => {
      if (error) return resolve(false);
      if (engine === "codex") return resolve(true);
      try { resolve(JSON.parse(stdout).loggedIn === true); } catch { resolve(false); }
    });
  });
}

/** Local status only. Never start a model turn to test availability, or propagate CLI output. */
export function engineProbe(detector: EngineDetector = createEngineDetector(), login = signedIn) {
  const inflight = new Map<EngineId,Promise<boolean>>();
  return (engine: EngineId) => {
    const active = inflight.get(engine);
    if (active) return active;
    const pending = detector.detect(engine).then(status => status.available && !!status.command && login(engine,status.command))
      .catch(() => false).finally(() => inflight.delete(engine));
    inflight.set(engine,pending);
    return pending;
  };
}
