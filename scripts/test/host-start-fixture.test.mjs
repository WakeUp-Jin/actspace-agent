// The fixture every Host process test starts with: it has to hand back the port the Host chose itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { waitForHostStart } from "./fixtures/host-start.mjs";

const child = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("returns the port from the ready line, also when the line arrives in pieces after other output", async () => {
  const host = child();
  let ready;
  const started = waitForHostStart(host).then(value => { ready = value; });
  host.stdout.write('a log line that mentions "hostId"\n{"hostId":"h1","state":"starting"}\n{"hostId":"h1","address":"127.0.0.1","po');
  host.stderr.write("first warning\n");
  await tick();
  assert.equal(ready, undefined, "a line without a port, or half of the ready line, is not a start");
  host.stdout.write('rt":43463,"state":"ready"}\n');
  await started;
  const { stderr, ...line } = ready;
  assert.deepEqual(line, { hostId: "h1", address: "127.0.0.1", port: 43463, state: "ready" });
  assert.equal(stderr(), "first warning\n");
  host.stderr.write("later warning\n");
  await tick();
  assert.equal(stderr(), "first warning\nlater warning\n", "stderr keeps collecting after the start");
  assert.equal(host.listenerCount("exit"), 0, "a later exit belongs to the test");
});

test("fails with what the Host wrote to stderr when it exits before it is listening", async () => {
  const host = child();
  const started = waitForHostStart(host);
  host.stderr.write("listen EADDRINUSE: address already in use 127.0.0.1:43463\n");
  await tick();
  host.emit("exit", 1);
  await assert.rejects(started, /^Error: Host exited 1: listen EADDRINUSE: address already in use 127\.0\.0\.1:43463\n$/);
});

test("fails after timeoutMs when the ready line never comes", async () => {
  const host = child();
  host.stdout.write("starting\n");
  await assert.rejects(waitForHostStart(host, { timeoutMs: 20 }), /^Error: Host did not start within 20ms: $/);
  assert.equal(host.stdout.listenerCount("data"), 0);
});
