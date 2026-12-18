import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { DesktopRpc } from "../service";
import { RemoteArtifacts } from "../remote-hosts/artifacts";
import { RemoteSessionRouter, attachmentUploadSources } from "../remote-hosts/session-router";
import { SpeechReceiver, saveMarkdown } from "../transfers";
import { HOST_LIMITS, HostError, type AttachmentRejection } from "@actspace/shared/host-protocol";
vi.mock("electron", () => ({ dialog: {}, Menu: {} }));

const ref = { sessionId: "fork", hostId: "" };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const chunk = (bytes: Buffer, size = bytes.length) => ({ size, data: bytes.toString("base64"), sha256: digest(bytes) });
function files(call: DesktopRpc["transport"]["call"]) {
  return new RemoteArtifacts(new RemoteSessionRouter(new DesktopRpc({ call })), () => undefined);
}

it("reads a 25 MiB session image in 100 verified parts, preserving fork and file identity", async () => {
  const size = 25 * 1024 * 1024;
  const bytes = Buffer.alloc(size, 7);
  const part = chunk(bytes.subarray(0, HOST_LIMITS.chunkBytes), size);
  let read = 0;
  const service = files(async (method, params) => {
    expect(params).toMatchObject({ sessionId: "fork", artifactId: "copy" });
    if (method === "artifacts.describe") return { name: "图.png", size, mediaType: "image/png", sha256: digest(bytes) };
    expect(method).toBe("artifacts.read");
    expect(params).toMatchObject({ offset: read++ * HOST_LIMITS.chunkBytes, length: HOST_LIMITS.chunkBytes });
    return part;
  });
  const result = await service.read(ref, "copy");
  expect(result.name).toBe("图.png");
  expect(result.bytes.equals(bytes)).toBe(true);
  expect(read).toBe(100);
});

it("never reads a rejected owner or accepts another session's attachment", async () => {
  const call = vi.fn(async () => { throw new Error("owner mismatch"); });
  await expect(files(call).preview(ref, "parent-file")).rejects.toThrow("owner mismatch");
  expect(call).toHaveBeenCalledExactlyOnceWith("artifacts.describe", { sessionId: "fork", artifactId: "parent-file" });
  expect(() => attachmentUploadSources(ref, [{ remoteArtifact: { sessionId: "parent", artifactId: "copy" } }])).toThrow("another session");
});

it.each(["oversize", "part", "file"])("rejects %s before returning any bytes", async failure => {
  const service = files(async method => method === "artifacts.describe"
    ? { size: failure === "oversize" ? 25 * 1024 * 1024 + 1 : 1, sha256: "incorrect" }
    : { ...chunk(Buffer.from("a")), ...(failure === "part" && { sha256: "incorrect" }) });
  await expect(service.read(ref, "id")).rejects.toThrow({ oversize: "大小超限", part: "分块校验", file: "文件校验" }[failure]);
});

it("aborts an oversized Markdown write on a mismatched acknowledgement", async () => {
  const call = vi.fn(async () => ({ writeId: "w", offset: 0 }));
  await expect(saveMarkdown(new DesktopRpc({ call }), { path: "x.md", content: "文".repeat(HOST_LIMITS.frameBytes) })).rejects.toThrow("写入进度错误");
  expect(call).toHaveBeenLastCalledWith("workspaces.abortMarkdownWrite", { writeId: "w" });
});

it.each(["played", "failed"])("finishes speech once after %s playback", async outcome => {
  const bytes = Buffer.from("audio");
  const play = vi.fn(async () => { if (outcome === "failed") throw new Error("audio error"); });
  const call = vi.fn(async () => chunk(bytes));
  const receiver = new SpeechReceiver(new DesktopRpc({ call }), { play, stop: vi.fn() });
  const result = receiver.receive({ clipId: "c", expiresAt: Date.now() + 5000, size: bytes.length, sha256: digest(bytes) });
  if (outcome === "failed") await expect(result).rejects.toThrow("audio error");
  else await result;
  expect(play).toHaveBeenCalledWith(bytes, expect.any(AbortSignal));
  expect(call).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith("englishLearning.finishSpeech", { clipId: "c", outcome });
});

it("ignores a late read failure from a cancelled clip without losing its replacement", async () => {
  const firstRead = Promise.withResolvers<ReturnType<typeof chunk>>();
  const bytes = Buffer.from("audio");
  const clip = { size: bytes.length, sha256: digest(bytes), expiresAt: Date.now() + 5000 };
  const call = vi.fn(async () => chunk(bytes)).mockReturnValueOnce(firstRead.promise);
  const play = vi.fn();
  const receiver = new SpeechReceiver(new DesktopRpc({ call }), { play, stop: vi.fn() });
  const first = receiver.receive({ ...clip, clipId: "old" });
  await receiver.cancel();
  const next = receiver.receive({ ...clip, clipId: "new" });
  firstRead.reject(new Error("Unknown speech clip"));
  await Promise.all([first, next]);
  expect(play).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(3);
  expect(call).toHaveBeenLastCalledWith("englishLearning.finishSpeech", { clipId: "new", outcome: "played" });
});

it("restores the selected attachment ids and releases staging after a Chat refusal", async () => {
  const { Submissions } = await import("../remote-hosts/submissions");
  const attachments = ["first", "second"].map(id => ({ id, name: id + ".txt", artifactId: id, kind: "file" as const }));
  const bytes = Buffer.from("two");
  const aborted: string[] = [];
  let attachment: AttachmentRejection = { code: "invalid_utf8", index: 1 };
  const rpc = new DesktopRpc({ call: async (method, params) => {
    if (method === "tasks.lookup") return { task: null };
    if (method === "uploads.begin") return { ...params, id: params.name, offset: 0 };
    if (method === "uploads.write" || method === "uploads.finish") return { id: params.uploadId, offset: 3, complete: true };
    if (method === "tasks.submit") throw new HostError("FORBIDDEN", "附件校验失败", false, attachment);
    if (method === "uploads.abort") { aborted.push(String(params.uploadId)); return {}; }
    throw new Error(method);
  } });
  const submitter = new Submissions(rpc, new RemoteSessionRouter(rpc), { read: async (_, id) => ({ bytes, name: id + ".txt" }) }, vi.fn());
  const input = { sessionId: "s", submissionId: "one", userInput: "读附件", attachments };
  await expect(submitter.submit(input)).resolves.toMatchObject({ acknowledgement: "rejected", attachmentIssue: {
    code: "invalid_utf8", fileName: "second.txt", attachmentId: "second",
  } });
  expect(aborted).toEqual(["first.txt", "second.txt"]);
  attachment = { code: "total_text_too_large", counts: [100000, 180000] };
  await expect(submitter.submit(input)).resolves.toMatchObject({ acknowledgement: "rejected", attachmentIssue: {
    code: "total_text_too_large", textCharacterCounts: { first: 100000, second: 180000 },
  } });
});

it("resumes an acknowledged prefix after disconnection, deduplicates submit and sends no local path", async () => {
  const { HostDisconnectedError } = await import("@actspace/client/host");
  const { Submissions } = await import("../remote-hosts/submissions");
  const bytes = Buffer.alloc(HOST_LIMITS.chunkBytes + 9, 7);
  const file = { id: "upload", size: bytes.length, name: "doc", sha256: digest(bytes) };
  let offset = 0;
  const call = vi.fn(async (method, params) => {
    if (method === "tasks.lookup") return { task: null };
    if (method === "uploads.begin" || method === "uploads.status") return { ...file, offset };
    if (method === "uploads.write") {
      expect(params.offset).toBe(offset);
      offset += Buffer.from(params.data, "base64").length;
      if (offset === HOST_LIMITS.chunkBytes) throw new HostDisconnectedError();
      return { ...file, offset };
    }
    if (method === "uploads.finish") return { ...file, offset, complete: true };
    if (method === "tasks.submit") return { task: { taskId: "one" } };
    throw Error(method);
  });
  const rpc = new DesktopRpc({ call }), send = vi.fn();
  const submitter = new Submissions(rpc, new RemoteSessionRouter(rpc), { read: async () => ({ bytes, name: "doc" }) }, send);
  const input = { sessionId: "s", submissionId: "sub", userInput: "test", attachments: [{ artifactId: "id" }] };
  expect(await submitter.submit(input)).toMatchObject({ acknowledgement: "rejected" });
  const [first, second] = await Promise.all([submitter.submit(input), submitter.submit(input)]);
  expect(first.task.taskId).toBe("one");
  expect(second).toEqual(first);
  expect(call.mock.calls.map(([method]) => method)).toEqual(["tasks.lookup", "uploads.begin", "uploads.write", "tasks.lookup", "uploads.status", "uploads.write", "uploads.finish", "tasks.submit"]);
  expect(call).toHaveBeenLastCalledWith("tasks.submit", { sessionId: "s", submissionId: "sub", content: "test", uploadIds: ["upload"] });
  expect(send).toHaveBeenCalledWith(expect.any(String), { sessionId: "s", submissionId: "sub", state: "uploading", bytes: bytes.length, total: bytes.length });
});
