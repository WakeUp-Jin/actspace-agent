import { randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { addModels, validateModels, ServiceSettings, type AddModels, checkSecrets } from "@actspace/settings";
import { StartupCleanupError } from "@actspace/cordis-adapter";
import { HostError } from "@actspace/shared/host-protocol";
import { readHostOwner } from "@actspace/host-lock";
import { setTimeout as delay } from "node:timers/promises";
import { HostAdmin, requestHostAdmin, type AdminRequest } from "./admin.js";

export async function withOfflineSettings<T>(dataRoot: string, run: (store: ServiceSettings, retainLease: () => void) => Promise<T>) {
  await checkSecrets(dataRoot);
  const lock = new HostAdmin(dataRoot, async () => null, { launch: "command" });
  await lock.open();
  let releaseLease = true;
  try {
    const store = await ServiceSettings.open(lock.owner.dataRoot, () => lock.assertOwned());
    try { return await run(store, () => { releaseLease = false; }); }
    catch (error) {
      if (error instanceof StartupCleanupError) releaseLease = false;
      throw error;
    } finally { await store.dispose(); }
  } finally { if (releaseLease) await lock.close(); }
}
async function merge(store: ServiceSettings, input: AddModels) {
  for (;;) {
    try { await addModels(store, input, store.revision); return; }
    catch (error) { if (!(error instanceof HostError) || error.kind !== "CONFLICT") throw error; }
  }
}
// The admin inbox contains only a random challenge and a loopback port. The
// one-time response with the secret is never written into either queue file.
export async function configureModels(root: string, input: AddModels) {
  validateModels(input);
  for (let attempt = 0; ; attempt++) {
    try { return await withOfflineSettings(root, store => merge(store, input)); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "HOST_RUNNING") break;
      if (code !== "SESSION_WRITER_LOCKED" || attempt >= 40) throw error;
      // Another one-shot command may still be publishing the owner record.
      // Only retry acquisition. Never remove a lock or submit a mutation twice.
      await delay(50);
      const owner = await readHostOwner(root);
      if (owner && owner.launch !== "command") throw error;
    }
  }
  const challenge = randomUUID();
  let used = false;
  const server = createServer((req, res) => {
    if (used || req.method !== "POST" || req.headers.authorization !== challenge) { res.writeHead(403).end(); return; }
    used = true;
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(input));
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No management port");
    await requestHostAdmin(root, "model", { port: address.port, challenge });
    if (!used) throw new Error("Model change was not acknowledged");
  } finally { server.close(); server.closeAllConnections(); }
}
export async function acceptModelChange(store: ServiceSettings, admin: AdminRequest) {
  const data = await new Promise<string>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: admin.port, method: "POST", path: "/", agent: false,
      headers: { authorization: admin.challenge }, signal: AbortSignal.timeout(4000) }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; if (body.length > 65536) res.destroy(new Error("Model change too large")); });
      res.on("error", reject);
      res.on("end", () => res.statusCode === 200 ? resolve(body) : reject(new Error("Model change rejected")));
    });
    req.on("error", reject); req.end();
  });
  let input: unknown;
  try { input = JSON.parse(data); } catch { throw new Error("Invalid model change"); }
  validateModels(input);
  await merge(store, input);
  return { revision: store.revision };
}
