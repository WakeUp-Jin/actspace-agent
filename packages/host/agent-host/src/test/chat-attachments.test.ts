import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HOST_LIMITS } from "@actspace/shared/host-protocol";
import { checkChatTaskSize } from "../chat-attachments.js";
import { HostUploads } from "../uploads.js";
import type { HostRpcOptions } from "../rpc.js";
import { fixtureRpc } from "./rpc-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "chat-附件-"));
  roots.push(root);
  const uploads = new HostUploads(root);
  const submitTask = vi.fn();
  const application = {
    submitTask, taskCommand: async () => ({ snapshot: { tasks: [] } }),
    inspectSession: async () => ({ agentMode: "chat", agentForm: "agent" }),
  };
  const rpc = fixtureRpc({
    application, uploads, state: () => "ready",
    config: { workspaces: [], providers: [], defaultModel: "local/model" },
  } as unknown as HostRpcOptions);
  const submit = (uploadIds: string[], content = "读附件") => rpc.dispatch("tasks.submit",
    { sessionId: "s", submissionId: "one", content, uploadIds },
    { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} });
  async function upload(name: string, data: string | Buffer) {
    const bytes = Buffer.from(data);
    const { id } = await uploads.begin({ deviceId: "d", sessionId: "s", name, size: bytes.length, sha256: digest(bytes) });
    for (let offset = 0; offset < bytes.length; offset += HOST_LIMITS.chunkBytes) {
      const part = bytes.subarray(offset, offset + HOST_LIMITS.chunkBytes);
      await uploads.write("d", "s", id, offset, part.toString("base64"), digest(part));
    }
    await uploads.finish("d", "s", id);
    return id;
  }
  return { uploads, submit, submitTask, upload, root };
}

it("embeds verified Chat text in order, preserving file bytes, line endings and image references", async () => {
  const { uploads, submitTask, upload, submit } = await fixture();
  const md = await upload("说明 [甲] 100% #✓.MD", "\uFEFF第一行\r\n📚\r\n");
  const txt = await upload("空.txt", "");
  const json = await upload("例.json", '{"示例":"一"}');
  const csv = await upload("表.CSV", "名,值\r\n甲,1");
  const image = await upload("图.png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await submit([md, txt, json, csv, image]);
  const { prepared } = submitTask.mock.calls[0]![2];
  expect(prepared).toEqual([
    { type: "text", text: "读附件" },
    { type: "artifact", label: "说明 [甲] 100% #✓.MD", artifact: { artifactId: md, mediaType: "text/markdown" }, text: "第一行\r\n📚\r\n" },
    { type: "artifact", label: "空.txt", artifact: { artifactId: txt, mediaType: "text/plain" }, text: "" },
    { type: "artifact", label: "例.json", artifact: { artifactId: json, mediaType: "application/json" }, text: '{"示例":"一"}' },
    { type: "artifact", label: "表.CSV", artifact: { artifactId: csv, mediaType: "text/csv" }, text: "名,值\r\n甲,1" },
    { type: "artifact", label: "图.png", artifact: { artifactId: image, mediaType: "image/png" } },
  ]);
  expect((await uploads.readForSession("s", md)).bytes.toString()).toBe("\uFEFF第一行\r\n📚\r\n");
});

it.each([
  ["无效.txt", Buffer.from([0xc0, 0x80]), "invalid_utf8"],
  ["二进制.md", Buffer.from("hi\0there"), "binary_content"],
  ["假图片.png", Buffer.from("ordinary text"), "unsupported_format"],
  ["不支持.pdf", Buffer.from("pdf"), "unsupported_format"],
  ["太长.csv", Buffer.alloc(1024 * 1024 + 1, 65), "text_too_large"],
] as const)("refuses %s before pinning or publishing any attachment", async (name, data, code) => {
  const { uploads, submitTask, upload, submit } = await fixture();
  const ids = [await upload("正常.txt", "Hello"), await upload(name, data)];
  await expect(submit(ids)).rejects.toMatchObject({ attachment: { index: 1, code } });
  expect(submitTask).not.toHaveBeenCalled();
  for (const id of ids) await uploads.abort("d", "s", id);
});

it("counts decoded characters across files and allows retry at the exact limit", async () => {
  const { uploads, submitTask, upload, submit } = await fixture();
  const md = await upload("中文.markdown", "字".repeat(128000));
  const txt = await upload("多一字.txt", "a".repeat(128001));
  await expect(submit([md, txt])).rejects.toMatchObject({ attachment: { code: "total_text_too_large", counts: [128000, 128001] } });
  await uploads.abort("d", "s", txt);
  await submit([md, await upload("修订.txt", "a".repeat(128000))]);
  expect(submitTask).toHaveBeenCalledOnce();
});

it("refuses content that changed after upload and does not pin it", async () => {
  const { root, submit, upload, uploads, submitTask } = await fixture();
  const id = await upload("条目.txt", "draft");
  await writeFile(join(root, id, "content"), "other");
  await expect(submit([id])).rejects.toMatchObject({ kind: "RECOVERY_BLOCKED" });
  expect(submitTask).not.toHaveBeenCalled();
  await uploads.abort("d", "s", id);
});

it.each([
  ["JSON 转义", "\u0001".repeat(256_000), "读附件"],
  ["中文附件和正文", "字".repeat(256_000), "读".repeat(100_000)],
  ["正文在 original 和 prepared 各存一次", "字".repeat(256_000), "读".repeat(50_000)],
])("rejects oversized Chat events before pinning or submitting (%s)", async (_, text, content) => {
  const { uploads, submitTask, upload, submit } = await fixture();
  const id = await upload("文本.txt", text);
  await expect(submit([id], content)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED", message: expect.stringContaining("1 MiB") });
  expect(submitTask).not.toHaveBeenCalled();
  await uploads.abort("d", "s", id);
});

it("allows the full character quota in Chinese when the serialized task fits", async () => {
  const { submitTask, upload, submit } = await fixture();
  const text = "字".repeat(256_000);
  await submit([await upload("中文.txt", text)]);
  expect(submitTask.mock.calls[0]![2].prepared[1].text).toBe(text);
});

it("allows exactly 864 KiB of task JSON and rejects one byte more", () => {
  const task = { prepared: [{ text: "" }] };
  const overhead = Buffer.byteLength(JSON.stringify(task));
  task.prepared[0]!.text = "x".repeat(864 * 1024 - overhead);
  expect(() => checkChatTaskSize(task)).not.toThrow();
  task.prepared[0]!.text += "x";
  expect(() => checkChatTaskSize(task)).toThrow("864 KiB");
});
