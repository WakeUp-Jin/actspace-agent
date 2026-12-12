import { mkdir, mkdtemp, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { HostDesk } from "../desk.js";
import { fixtureRpc } from "./rpc-fixture.js";
import type { HostRpcOptions } from "../rpc.js";
import type { HostRequestContext } from "../server.js";
import { HostSpaceMembers, placeReceivedFile, safePathSegment } from "../received.js";
import { HostUploads } from "../uploads.js";

const context: HostRequestContext = { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const desk = () => new HostDesk({ online: () => true, publish() {} });

async function stage(uploads: HostUploads, sessionId: string, text: string, name = "a.txt") {
  const upload = await uploads.begin({ deviceId: "d", sessionId, name, size: Buffer.byteLength(text), sha256: sha(text) });
  await uploads.write("d", sessionId, upload.id, 0, Buffer.from(text).toString("base64"), sha(text));
  await uploads.finish("d", sessionId, upload.id);
  return upload.id;
}
async function fixture(options: { space?: boolean; spaceName?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "place-"));
  const workspace = join(root, "ws"); await mkdir(workspace);
  const uploads = new HostUploads(join(root, "uploads"));
  const spaceMembers = new HostSpaceMembers(join(root, "members"));
  await spaceMembers.record("s", { spaceId: "sp1", spaceName: options.spaceName ?? "我的 Space" });
  const real = await realpath(workspace);
  const application = { inspectSession: async () => ({ workspaceRoot: real, ...(options.space === false ? {} : { space: { spaceId: "sp1", role: "worker" } }) }) };
  const rpc = fixtureRpc({ state: () => "ready", config: { workspaces: [{ id: "main", path: real }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" }, application, uploads, desk: desk(), spaceMembers } as unknown as HostRpcOptions);
  return { root, workspace: real, uploads, rpc, spaceMembers };
}

it("files.place copies the staged upload into actspace-received/<Space name>/ and deletes the staging", async () => {
  const { workspace, uploads, rpc, root } = await fixture();
  const id = await stage(uploads, "s", "hello");
  const result = await rpc.dispatch("files.place", { uploadId: id, sessionId: "s", name: "notes.txt" }, context) as { path: string };
  expect(result.path).toBe(join(workspace, "actspace-received", "我的 Space", "notes.txt"));
  expect(await readFile(result.path, "utf8")).toBe("hello");
  expect(await readdir(join(root, "uploads"))).toEqual([]);
});
it("a second file with the same name gets (2), (3) before the extension", async () => {
  const { uploads, rpc } = await fixture();
  const paths: string[] = [];
  for (const text of ["one", "two", "three"]) paths.push(((await rpc.dispatch("files.place", { uploadId: await stage(uploads, "s", text), sessionId: "s", name: "r.pdf" }, context)) as { path: string }).path);
  expect(paths.map(path => path.split("/").at(-1))).toEqual(["r.pdf", "r (2).pdf", "r (3).pdf"]);
  expect(await readFile(paths[0]!, "utf8")).toBe("one");
});
it("files.place refuses a name with a separator or .. and keeps the staging", async () => {
  const { uploads, rpc } = await fixture();
  const id = await stage(uploads, "s", "x");
  for (const name of ["../evil", "a/b", "a\\b", "..", "."]) await expect(rpc.dispatch("files.place", { uploadId: id, sessionId: "s", name }, context)).rejects.toThrow();
  await expect(uploads.status("d", "s", id)).resolves.toMatchObject({ complete: true });
});
it("files.place refuses a session that is not a Space member, a half upload and another device's upload", async () => {
  const plain = await fixture({ space: false });
  await expect(plain.rpc.dispatch("files.place", { uploadId: await stage(plain.uploads, "s", "x"), sessionId: "s", name: "a" }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  const { uploads, rpc } = await fixture();
  const half = await uploads.begin({ deviceId: "d", sessionId: "s", name: "a", size: 5, sha256: sha("hello") });
  await expect(rpc.dispatch("files.place", { uploadId: half.id, sessionId: "s", name: "a" }, context)).rejects.toMatchObject({ kind: "CONFLICT" });
  const id = await stage(uploads, "s", "x");
  await expect(rpc.dispatch("files.place", { uploadId: id, sessionId: "s", name: "a" }, { ...context, deviceId: "other" })).rejects.toMatchObject({ kind: "FORBIDDEN" });
});
it("placeReceivedFile will not follow a symlinked actspace-received or Space directory out of the workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "place-link-")), outside = join(root, "outside"), workspace = join(root, "ws");
  await mkdir(outside); await mkdir(workspace);
  const source = join(root, "src"); await writeFile(source, "x");
  const input = { workspaceRoot: workspace, spaceName: "S", name: "a.txt", source: { path: source, size: 1, sha256: sha("x") } };
  await symlink(outside, join(workspace, "actspace-received"));
  await expect(placeReceivedFile(input)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(await readdir(outside)).toEqual([]);
  const second = join(root, "ws2"); await mkdir(join(second, "actspace-received"), { recursive: true });
  await symlink(outside, join(second, "actspace-received", "S"));
  await expect(placeReceivedFile({ ...input, workspaceRoot: second })).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(await readdir(outside)).toEqual([]);
});
it("placeReceivedFile will not write through a symlink already sitting at the target name", async () => {
  const root = await mkdtemp(join(tmpdir(), "place-file-")), workspace = join(root, "ws"), target = join(workspace, "actspace-received", "S");
  await mkdir(target, { recursive: true });
  const victim = join(root, "victim"); await writeFile(victim, "keep");
  await symlink(victim, join(target, "a.txt"));
  const source = join(root, "src"); await writeFile(source, "x");
  const path = await placeReceivedFile({ workspaceRoot: workspace, spaceName: "S", name: "a.txt", source: { path: source, size: 1, sha256: sha("x") } });
  expect(path.endsWith("a (2).txt")).toBe(true); expect(await readFile(victim, "utf8")).toBe("keep");
});
it("safePathSegment strips separators and .. but keeps a normal name", () => {
  expect(safePathSegment("a/b\\c", "x")).toBe("a_b_c"); expect(safePathSegment("..", "x")).toBe("x"); expect(safePathSegment("v1..2", "x")).toBe("v1.2"); expect(safePathSegment("我的 Space", "x")).toBe("我的 Space");
});

it("sessions.create with spaceMember writes the worker space ref and remembers the Space name; sessions.list still hides it", async () => {
  const createMainSession = vi.fn(async (sessionId: string) => ({ sessionId }));
  const root = await mkdtemp(join(tmpdir(), "member-"));
  const spaceMembers = new HostSpaceMembers(join(root, "members"));
  const rpc = fixtureRpc({ state: () => "ready", config: { workspaces: [{ id: "main", path: "/ws" }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" },
    application: { createMainSession, taskCommand: async () => ({}), listSessions: async () => [{ sessionId: "a" }, { sessionId: "b", space: { spaceId: "sp", role: "worker" } }] },
    observations: { publish() {} }, desk: desk(), spaceMembers } as unknown as HostRpcOptions);
  await rpc.dispatch("sessions.create", { sessionId: "m1", workspaceId: "main", spaceMember: { spaceId: "sp", spaceName: "报告" } }, context);
  expect(createMainSession.mock.calls[0]![5]).toEqual({ space: { spaceId: "sp", role: "worker" } });
  expect(await new HostSpaceMembers(join(root, "members")).get("m1")).toEqual({ spaceId: "sp", spaceName: "报告" });
  expect(await rpc.dispatch("sessions.list", {}, context)).toEqual([{ sessionId: "a" }]);
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", spaceMember: { spaceId: "sp", spaceName: "报" }, agentId: "x" }, context)).rejects.toThrow("cannot also name");
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", spaceMember: { spaceId: "sp" } }, context)).rejects.toThrow();
});
it("a Host without the desk refuses spaceMember and spaceContext and does not advertise spaceMember", async () => {
  const rpc = fixtureRpc({ state: () => "ready", config: { workspaces: [{ id: "main", path: "/ws" }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" }, application: {}, observations: { publish() {} } } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", spaceMember: { spaceId: "s", spaceName: "n" } }, context)).rejects.toThrow("cannot serve");
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "i", content: "x", spaceContext: { system: "y" } }, context)).rejects.toThrow("cannot serve");
  expect(((await rpc.dispatch("host.describe", {}, context)) as { capabilities: Record<string, unknown> }).capabilities).not.toHaveProperty("spaceMember");
});
it("tasks.submit binds the return route to the original task and refuses conflicting retries", async () => {
  let tasks: { submissionId: string; content: unknown }[] = [];
  const submitTask = vi.fn(async (_s: string, submissionId: string, content: unknown) => { tasks = [{ submissionId, content }]; return { accepted: true }; });
  const d = desk();
  const rpc = fixtureRpc({ state: () => "ready", config: { workspaces: [{ id: "main", path: "/ws" }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" },
    application: { submitTask, taskCommand: async () => ({ snapshot: { tasks } }), inspectSession: async () => ({ space: { spaceId: "sp", role: "worker" } }) }, spaceMembers: { get: async () => ({ spaceId: "sp" }) }, desk: d } as unknown as HostRpcOptions);
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "t1", content: "go", spaceContext: { system: "成员：甲、乙" } }, context);
  expect(submitTask.mock.calls[0]![2]).toMatchObject({ original: { userInput: "go" }, spaceReturn: { deviceId: "d", spaceId: "sp", context: { system: "成员：甲、乙" } } });
  expect(d.turnContext("s")).toBeUndefined();
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "t1", content: "go", spaceContext: { system: "成员：甲、乙、丙", notices: "新通知" } }, context)).rejects.toMatchObject({ kind: "CONFLICT" });
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "t1", content: "other", spaceContext: { system: "成员：甲、乙" } }, context)).rejects.toThrow("different content");
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "t2", content: "go", spaceContext: { system: "新一轮" } }, context);
  expect(tasks[0]?.content).toMatchObject({ spaceReturn: { context: { system: "新一轮" } } });
});
it("tasks.submit refuses a spaceContext on a session without a space header", async () => {
  const rpc = fixtureRpc({ state: () => "ready", config: { workspaces: [{ id: "main", path: "/ws" }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" }, application: { inspectSession: async () => ({}) }, desk: desk() } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "i", content: "x", spaceContext: { system: "y" } }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
});
it("desk.reply answers a pending call, an unknown callId is CONFLICT, desk.pending lists what is open, and files.place waits behind maintenance", async () => {
  const published: { callId: string }[][] = [];
  const d = new HostDesk({ online: () => true, publish: calls => { published.push([...calls]); } });
  let state: "ready" | "draining" = "ready";
  const rpc = fixtureRpc({ state: () => state, config: { workspaces: [], providers: [] }, application: {}, desk: d } as unknown as HostRpcOptions);
  d.track({ sessionId: "s", tasks: [{ taskId: "t", content: { spaceReturn: { deviceId: "d", spaceId: "sp", context: { system: "成员" } } } }],
    runs: [{ taskId: "t", state: "running" }] } as unknown as Parameters<HostDesk["track"]>[0]);
  const result = d.call({ sessionId: "s", taskId: "t", method: "space.board", params: { section: "tasks" } });
  expect(await rpc.dispatch("desk.pending", {}, context)).toMatchObject({ calls: [{ callId: published[0]![0]!.callId }] });
  await rpc.dispatch("desk.reply", { callId: published[0]![0]!.callId, result: { version: 1, tasks: [] } }, context);
  await expect(result).resolves.toEqual({ version: 1, tasks: [] });
  await expect(rpc.dispatch("desk.reply", { callId: "unknown", result: 1 }, context)).rejects.toMatchObject({ kind: "CONFLICT" });
  await expect(rpc.dispatch("desk.reply", { callId: "x" }, context)).rejects.toThrow();
  state = "draining";
  await expect(rpc.dispatch("files.place", { uploadId: "u", sessionId: "s", name: "a" }, context)).rejects.toMatchObject({ kind: "MAINTENANCE" });
  await expect(rpc.dispatch("desk.pending", {}, context)).resolves.toEqual({ calls: [] });
});
