import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const protocolVersion = "0.2.0";

// Chrome's end of the native messaging protocol. No Chrome process or real profile is involved.
function launchExtension(binary, cwd, version, instanceId = randomUUID()) {
  const host = spawn(binary, ["chrome-extension://eneeikpgpieikinaimmgmdiafbgbanei/", "--parent-window=0"], {
    cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  let failed;
  const closed = once(host, "close").catch(error => {
    failed = error;
    return [null];
  });
  const requests = new Set();
  let stderr = "";
  let pending = Buffer.alloc(0);
  host.stderr.on("data", chunk => { stderr += chunk; });
  host.stdin.on("error", error => { failed = error; });

  function send(message) {
    const payload = Buffer.from(JSON.stringify({ protocolVersion, ...message }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    host.stdin.write(Buffer.concat([header, payload]));
  }
  host.stdout.on("data", chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4 && pending.length >= pending.readUInt32LE() + 4) {
      const size = pending.readUInt32LE();
      const { id, method } = JSON.parse(pending.subarray(4, size + 4).toString());
      pending = pending.subarray(size + 4);
      if (requests.has(id)) failed = new Error("Native requests reused an ID.");
      requests.add(id);
      const result = method.endsWith(".info") ? { version, instanceId, protocolVersion, capabilities: { tabs: true } }
        : method.endsWith(".tabs.list") ? [] : method.endsWith(".ping") ? { pong: true } : {};
      send({ id, ok: true, result });
    }
  });
  send({ method: "agent_browser_bridge.event.instance_ready", params: { instanceId, extensionVersion: version, protocolVersion } });
  return {
    instanceId,
    click: () => send({ method: "agent_browser_bridge.event.instance_selected", params: { instanceId } }),
    async close() {
      if (!host.stdin.writableEnded) host.stdin.end();
      const timer = setTimeout(() => host.kill(), 5000);
      try {
        const [code] = await closed;
        if (failed) throw failed;
        assert.equal(code, 0, stderr);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export async function verifyNativeBrowser({ cwd, home, bundledRoot, packageDir }) {
  const saved = new Map(["ABB_SUPPORT_DIR", "ABB_SOCKET", "ABB_CHROME_MANIFEST_PATH"].map(key => [key, process.env[key]]));
  // Standalone host mode writes only a test manifest. No HKCU changes.
  const support = process.env.ABB_SUPPORT_DIR = join(cwd, "本机助手");
  const manifest = process.env.ABB_CHROME_MANIFEST_PATH = join(cwd, "隔离登记.json");
  delete process.env.ABB_SOCKET;
  const extensions = [];
  let service;
  try {
    const { BrowserBridgeService } = await import(pathToFileURL(join(packageDir, "browser-bridge-service.js")).href);
    const { SocketBrowserBridgeTransport } = await import(pathToFileURL(join(packageDir, "node-capability.js")).href);
    const { extensionVersion } = JSON.parse(await readFile(join(bundledRoot, "manifest.json"), "utf8"));
    service = new BrowserBridgeService({ dataRoot: home, bundledRoot });
    const attached = await service.connect();
    assert.ok(attached.ok, attached.error);
    assert.equal(JSON.parse(await readFile(manifest, "utf8")).path, service.binPath);
    service.setRuntimeReady(true);

    const start = id => {
      const extension = launchExtension(service.binPath, cwd, extensionVersion, id);
      extensions.push(extension);
      return extension;
    };
    const check = async (state, count, selected) => {
      let status;
      for (let attempt = 0; attempt < 8; attempt++) {
        status = await service.getStatus();
        if (status.runState === state && (status.instances?.length ?? 0) === count) break;
        await delay(150);
      }
      assert.equal(status.runState, state, JSON.stringify(status.doctorChecks));
      assert.equal(status.instances?.length ?? 0, count);
      if (selected) assert.equal(status.selectedInstanceId, selected.instanceId);
      assert.equal(service.isBrowserAllowed(), state === "ready");
    };

    await check("extension_offline", 0);
    const first = start();
    await check("ready", 1, first);
    const transport = new SocketBrowserBridgeTransport({ socketPath: service.socketPath, sessionId: "test", turnId: "one" });
    try {
      const replies = await Promise.all(Array.from({ length: 12 }, () => transport.request("agent_browser_bridge.info", {})));
      for (const reply of replies) assert.equal(reply.instanceId, first.instanceId);
    } finally { await transport.dispose(); }

    const second = start();
    await check("ready", 2, first);
    assert.ok((await service.selectInstance("")).ok);
    await check("awaiting_selection", 2);
    assert.equal((await service.selectInstance(second.instanceId)).ok, false);
    second.click();
    await check("ready", 2, second);
    await second.close();
    await check("extension_offline", 1);
    const next = start(second.instanceId);
    await check("ready", 2, next);
    assert.ok((await service.disconnect()).ok);
    await check("disconnected", 0);
    await first.close();
    await next.close();
    assert.deepEqual(await readdir(join(support, "instances")), []);
  } finally {
    service?.dispose();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.all(extensions.map(extension => extension.close()));
  }
}
