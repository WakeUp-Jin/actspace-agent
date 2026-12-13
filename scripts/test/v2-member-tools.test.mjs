import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Space tools: first file, interrupted chunk, both lost receipts, board and durable offline mail", {
  timeout: 45000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "member-tools-"));
  const children = new Set();
  t.after(async () => {
    for (const child of children) child.kill();
    await rm(base, { recursive: true, force: true });
  });
  async function start(role, port = 0) {
    const root = join(base, role);
    await mkdir(root, { recursive: true });
    const child = fork(new URL("./fixtures/member-tools.mjs", import.meta.url), [role, String(port)], {
      env: {
        ...process.env,
        HOME: root,
        ACTSPACE_HOME: join(root, "home"),
        ACTSPACE_DESKTOP_DATA_DIR: join(root, "desktop"),
      },
    });
    children.add(child);
    return async (name, input) => {
      const controller = new AbortController();
      try {
        const options = { signal: controller.signal };
        const result = Promise.race([
          once(child, "message", options),
          once(child, "exit", options).then(() => assert.fail("Unexpected exit " + role + " " + name)),
        ]);
        child.send({ name, input });
        const [reply] = await result;
        assert.ifError(reply.error);
        if (name === "close") {
          children.delete(child);
          child.kill();
        }
        return reply.value;
      } finally {
        controller.abort();
      }
    };
  }
  let worker = await start("worker");
  let owner = await start("owner");
  const pair = await worker("pair");
  const space = await owner("create", pair);
  await worker("tools", space);
  await owner("library", space);
  await owner("close");
  const old = await worker("offline");
  await worker("close");
  worker = await start("worker", pair.port);
  owner = await start("owner");
  await owner("received", space);
  const id = await owner("repair", { pairingId: space.pairingId, code: (await worker("pair")).code });
  await worker("stale", { id, old });
  await owner("close");
  await worker("close");
});
