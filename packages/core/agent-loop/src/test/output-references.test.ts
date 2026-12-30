import { expect, it } from "vitest";
import type { LlmMessage } from "@actspace/llm-service";
import { runToolStreamFixture } from "../testing.js";

it("replays a large text tool artifact as a file reference, never an image", async () => {
  const requests: (readonly LlmMessage[])[] = [];
  const artifact = { artifactId: "full-output", mediaType: "text/plain", size: 40871, sha256: "fixture" };
  const run = await runToolStreamFixture({
    resolveArtifact: async () => ({ path: "/managed/full-output", mediaType: "text/plain" }),
    execute: async () => ({ status: "completed", summary: "Bash completed", modelOutput: [{ type: "text", text: "bounded head" }, { type: "artifact", artifact, label: "Full Bash output" }], artifacts: [artifact] }),
    onMessages: (messages) => requests.push(messages),
  });
  const tool = requests[1].find((message) => message.role === "tool")!;
  expect(tool.content).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: "image" })]));
  expect(JSON.stringify(tool.content)).toContain("full-output");
  expect(JSON.stringify(tool.content)).toContain("/managed/full-output");
  expect(JSON.stringify(tool.content)).toContain("offset/limit");
  expect(run.result.reason).toBe("completed");
  expect(JSON.stringify(run.journal)).not.toContain("base64");
});

it("persists the sanitized terminal failure and publishes it live", async () => {
  let journal: readonly any[] = [];
  const live: any[] = [];
  await expect(runToolStreamFixture({ beforeFinalText: async () => { throw new Error("Provider rejected request token-abcdefgh"); }, onJournal: (events) => { journal = events; }, onLiveEvent: (event) => live.push(event) })).rejects.toThrow();
  const terminal = journal.find((event) => event.type === "turn/end");
  expect(terminal?.data.failure?.message).toContain("Provider rejected request");
  expect(JSON.stringify(terminal)).not.toContain("token-abcdefgh");
  expect(live.at(-1).failure).toEqual(terminal.data.failure);
});

it("keeps a missing historical output reference explicit without failing the next request", async () => {
  const requests: (readonly LlmMessage[])[] = [];
  const run = await runToolStreamFixture({
    resolveArtifact: async () => { throw new Error("file missing"); },
    execute: async () => ({ status: "completed", summary: "Bash completed", modelOutput: [{ type: "text", text: "saved head" }, { type: "artifact", artifact: { artifactId: "old-output", mediaType: "text/plain", size: 40000, sha256: "fixture" } }] }),
    onMessages: (messages) => requests.push(messages),
  });
  expect(run.result.reason).toBe("completed");
  expect(JSON.stringify(requests[1])).toContain("Full output file is unavailable");
  expect(JSON.stringify(requests[1])).toContain("saved head");
});

it("pairs user images with their session-bound originals in Agent requests only", async () => {
  const requests: (readonly LlmMessage[])[] = [];
  const artifact = { artifactId: "upload", mediaType: "image/png" };
  await runToolStreamFixture({
    mode: "agent",
    content: [{ type: "artifact", artifact, label: "screen.png" }],
    resolveArtifact: async (sessionId, id) => ({ path: "/managed/" + sessionId + "/" + id + "/content", mediaType: "image/png" }),
    onMessages: messages => requests.push(messages),
  });
  const user = requests[0].find(message => message.role === "user")!;
  expect(user.content).toContainEqual(expect.objectContaining({ type: "image", artifactId: "upload" }));
  expect(user.content).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringMatching(/\/managed\/.+\/upload\/content/) }));
});

it.each(["chat", "plan"] as const)("keeps %s image inputs free of host paths", async mode => {
  const requests: (readonly LlmMessage[])[] = [];
  let reads = 0;
  await runToolStreamFixture({
    mode, terminalOnly: true,
    content: [{ type: "artifact", artifact: { artifactId: "upload", mediaType: "image/png" } }],
    resolveArtifact: async () => { reads++; return { path: "/managed/private", mediaType: "image/png" }; },
    onMessages: messages => requests.push(messages),
  });
  expect(reads).toBe(0);
  expect(requests[0].find(message => message.role === "user")?.content).toEqual([{ type: "image", artifactId: "upload", mimeType: "image/png" }]);
});
