import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const steps = [
  ["board_update", { op: "post_notice", text: "tools-canary" }],
  ["board_read", {}],
  ["message_agents", { to: ["coordinator"], text: "tools-roundtrip" }],
  ["send_file", { path: "a.bin" }],
];

function reply({ streams, tools, messages, emit, end, finish }) {
  const step = steps[streams.length];
  streams.push({ tools, messages });
  if (!step) return end("done");
  const [name, args] = step;
  emit({
    role: "assistant",
    tool_calls: [
      { index: 0, id: "call_" + streams.length, type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
  emit({}, "tool_calls");
  finish();
}

export async function verifyMemberTools(t, fixture, until) {
  const f = await fixture(t, false, reply);
  await writeFile(join(f.executor.workspace, "a.bin"), "cli fixture");
  await f.send("tools");
  await until(async () => (await f.results()).length, "tools result");
  assert.equal(f.streams.length, steps.length + 1);
  const tools = f.streams[0].tools.map(t => t.function);
  for (const [name] of steps) assert.equal(tools.filter(tool => tool.name === name).length, 1, name);
  const file = tools.find(t => t.name === "send_file");
  assert.match(file.description, /来访成员/);
  assert.deepEqual(file.parameters.required, ["path"]);
  assert.equal(file.parameters.properties.to, undefined);
  const journal = await f.executor.journal(await f.session());
  assert.deepEqual(
    journal.filter(e => e.type === "tool/result").map(e => [e.data.summary, e.data.status]),
    steps.map(([name]) => [name, "completed"]),
  );
  assert.match(f.streams[2].messages.at(-1).content, /tools-canary/);
  const messages = await f.owner.value("spaces.messages", { spaceId: f.spaceId });
  assert.equal(messages.entries.filter(e => e.preview === "tools-roundtrip").length, 1);
  const list = await f.owner.value("spaces.library", { spaceId: f.spaceId });
  assert.equal(list.length, 1);
  assert.equal(await readFile(list[0].path, "utf8"), "cli fixture");
}
