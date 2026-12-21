import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import * as storage from "../storage.js";
import { MemberFiles } from "../member-tools.js";
import type { HostArtifacts } from "../artifacts.js";
import type { MemberOperation } from "@actspace/shared/host-protocol";
import { fixtureRpc } from "./rpc-fixture.js";
import type { HostRpcOptions } from "../rpc.js";
import type { HostRequestContext } from "../server.js";
import { placeReceivedFile, safePathSegment } from "../received.js";
import { HostUploads } from "../uploads.js";

const context: HostRequestContext = { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const binding = {pairingId:"pair",ownerHostId:"a",hostId:"b",spaceId:"sp",memberId:"m",agentId:"agt_main"};
/** A directory for the running test, removed when the test finishes. */
async function temp(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function fixture() {
  const root = await temp("place-");
  const workspace = join(root, "ws"); await mkdir(workspace);
  const uploads = new HostUploads(join(root, "uploads"));
  const files = () => new MemberFiles(root, uploads, {} as HostArtifacts);
  const call = (requestId: string, payload: MemberOperation["payload"], method: MemberOperation["method"]="file.upload", sessionId="s") =>
    files().handle({ method, sessionId, binding, requestId, payload }, workspace);
  const begin = async (id:string,name:string, text:string) => {
    const result = await call(id,{op:"begin",name,sha256:sha(text),size:Buffer.byteLength(text)});
    if (!result || typeof result!=="object" || !("id" in result)) throw Error("Missing upload");
    return result.id;
  };
  const place = async (id:string,name:string,text:string) => {
    const uploadId = await begin(id,name,text);
    await call(id,{op:"write",uploadId,offset:0,data:Buffer.from(text).toString("base64"),sha256:sha(text)});
    await call(id,{op:"finish",uploadId});
    const result = await call(id,{uploadId,spaceName:"我的 Space"},"file.place");
    if (!result || typeof result!=="object" || !("path" in result) || typeof result.path !== "string") throw Error("Missing path");
    return result.path;
  };
  return {root,workspace:await realpath(workspace),call,begin,place};
}
it.each(["created", "synced", "linked", "absent", "replaced", "unconfirmed", "modified"])("replays the same placement after %s without adopting an identical sibling", async cut => {
  const { workspace, root, call, begin, place } = await fixture();
  await place("first", "a.bin", "same");
  const uploadId = await begin("second", "a.bin", "same");
  await call("second", { op: "write", uploadId, offset: 0, data: Buffer.from("same").toString("base64"), sha256: sha("same") });
  await call("second", { op: "finish", uploadId });
  const retry = () => call("second", { uploadId, spaceName: "我的 Space" }, "file.place");
  const write = storage.writeDurableJson;
  const beforeLink = cut === "created" || cut === "synced";
  const spy = vi.spyOn(storage, "writeDurableJson").mockImplementation(async (path, value) => {
    const row = value as { placing?: { staging: string }; path?: string };
    if (row.placing && row.path && !beforeLink) throw new Error("crash");
    await write(path, value);
    if (row.placing && beforeLink) {
      if (cut === "synced") await writeFile(row.placing.staging, "same", { flush: true });
      throw new Error("crash");
    }
  });
  try { await expect(retry()).rejects.toThrow("crash"); } finally { spy.mockRestore(); }
  const dir = join(workspace, "actspace-received", "我的 Space");
  const path = join(dir, "a (2).bin");
  const receipt = { path, sha256: sha("same") };
  const stageName = (await readdir(dir)).find(name => name.endsWith(".part"))!;
  const stage = join(dir, stageName);
  const replaced = cut === "replaced" || cut === "unconfirmed";
  if (cut === "absent" || replaced) await rename(stage, join(root, "removed"));
  if (replaced) await writeFile(stage, "same", { flag: "wx" });
  if (cut === "unconfirmed") {
    await rename(path, join(root, "original"));
    await writeFile(path, "same", { flag: "wx" });
  }
  if (cut === "modified") await writeFile(path, "edit");
  const inode = beforeLink ? undefined : (await stat(path)).ino;
  if (cut === "unconfirmed" || cut === "modified") {
    await expect(call("second", {}, "file.lookup")).rejects.toMatchObject({ kind: "CONFLICT" });
    await expect(retry()).rejects.toMatchObject({ kind: "CONFLICT" });
    expect((await stat(path)).ino).toBe(inode);
    expect(await readFile(stage, "utf8")).toBe(cut === "modified" ? "edit" : "same");
    expect(await readdir(dir)).toHaveLength(3);
    return;
  }
  expect(await call("second", {}, "file.lookup")).toEqual(beforeLink ? null : receipt);
  expect(await retry()).toEqual({ path });
  expect(await call("second", {}, "file.lookup")).toEqual(receipt);
  expect(await readFile(path, "utf8")).toBe("same");
  if (!beforeLink) expect((await stat(path)).ino).toBe(inode);
  if (replaced) expect(await readFile(stage, "utf8")).toBe("same");
  expect((await readdir(dir)).sort()).toEqual([...(replaced ? [stageName] : []), "a (2).bin", "a.bin"]);
  expect(await readdir(join(root, "uploads"))).toEqual(["unsettled.json"]);
});
it.each(["truncated", "missing ready"])("preserves the linked file and rejects a damaged receipt (%s)", async damage => {
  const { root, call, place } = await fixture();
  const write = storage.writeDurableJson;
  const spy = vi.spyOn(storage, "writeDurableJson").mockImplementation(async (path, value) => {
    if ((value as { path?: string }).path) throw new Error("crash");
    await write(path, value);
  });
  try { await expect(place("bad", "a.bin", "same")).rejects.toThrow("crash"); } finally { spy.mockRestore(); }
  const dir = join(root, "member-files");
  const receipt = join(dir, (await readdir(dir))[0]!);
  const raw = await readFile(receipt, "utf8");
  const row = JSON.parse(raw);
  delete row.placing.ready;
  const damaged = damage === "truncated" ? raw.slice(0, 21) : JSON.stringify(row);
  await writeFile(receipt, damaged);
  await expect(call("bad", {}, "file.lookup")).rejects.toMatchObject({ kind: "CONFLICT" });
  await expect(call("bad", { uploadId: row.uploadId, spaceName: "我的 Space" }, "file.place"))
    .rejects.toMatchObject({ kind: "CONFLICT" });
  expect(await readFile(receipt, "utf8")).toBe(damaged);
  expect(await readFile(row.placing.target, "utf8")).toBe("same");
  expect((await stat(row.placing.staging)).ino).toBe((await stat(row.placing.target)).ino);
  expect(await place("good", "a.bin", "other")).toMatch(/a \(2\)\.bin$/);
});
it("commits once and answers a lost receipt from disk after staging is gone", async () => {
  const {workspace,call,place,root} = await fixture();
  const path = await place("d","notes.txt","hello");
  expect(path).toBe(join(workspace,"actspace-received","我的 Space","notes.txt"));
  expect(await readFile(path,"utf8")).toBe("hello");
  expect(await readdir(join(root, "uploads"))).toEqual(["unsettled.json"]);
  expect(await call("d",{},"file.lookup")).toEqual({path,sha256:sha("hello")});
  expect(await call("d",{},"file.lookup","other")).toBeNull();
  await expect(call("d",{op:"begin",name:"notes.txt",size:3,sha256:sha("bad")})).rejects.toMatchObject({kind:"CONFLICT"});
});
it("preserves all files sharing the same name",async()=>{
  const {place} = await fixture();
  const paths:string[]=[];
  for(const text of ["one","two","three"]) paths.push(await place(text,"r.pdf",text));
  expect(paths.map(path => basename(path))).toEqual(["r.pdf","r (2).pdf","r (3).pdf"]);
  expect(await readFile(paths[0]!,"utf8")).toBe("one");
});
it("rejects invalid names, half uploads, foreign receipts and reads outside an offer",async()=>{
  const {call,begin} = await fixture();
  for (const name of ["../evil", "a/b", "a\\b", "..", "."]) await expect(begin("d",name,"x")).rejects.toThrow();
  const uploadId = await begin("d","notes","x");
  await expect(call("d",{uploadId,spaceName:"sp"},"file.place")).rejects.toMatchObject({kind:"CONFLICT"});
  await expect(call("e",{uploadId,spaceName:"sp"},"file.place")).rejects.toMatchObject({kind:"FORBIDDEN"});
  await expect(call("d",{offset:0,length:1},"file.read")).rejects.toMatchObject({kind:"FORBIDDEN"});
});
it("placeReceivedFile will not follow a symlinked actspace-received or Space directory out of the workspace", async () => {
  const root = await temp("place-link-"), outside = join(root, "outside"), workspace = join(root, "ws");
  await mkdir(outside); await mkdir(workspace);
  const source = join(root, "src"); await writeFile(source, "x");
  const input = { workspaceRoot: workspace, spaceName: "S", name: "a.txt", source: { path: source, size: 1, sha256: sha("x") } };
  await symlink(outside, join(workspace, "actspace-received"), "junction");
  await expect(placeReceivedFile(input)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(await readdir(outside)).toEqual([]);
  const second = join(root, "ws2"); await mkdir(join(second, "actspace-received"), { recursive: true });
  await symlink(outside, join(second, "actspace-received", "S"), "junction");
  await expect(placeReceivedFile({ ...input, workspaceRoot: second })).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(await readdir(outside)).toEqual([]);
});
it("placeReceivedFile will not write through a symlink already sitting at the target name", async () => {
  const root = await temp("place-file-"), workspace = join(root, "ws"), target = join(workspace, "actspace-received", "S");
  await mkdir(target, { recursive: true });
  const victim = join(root, "victim"); await writeFile(victim, "keep");
  if (process.platform === "win32") await symlink(root, join(target, "a.txt"), "junction");
  else await symlink(victim, join(target, "a.txt"));
  const source = join(root, "src"); await writeFile(source, "x");
  const path = await placeReceivedFile({ workspaceRoot: workspace, spaceName: "S", name: "a.txt", source: { path: source, size: 1, sha256: sha("x") } });
  expect(path.endsWith("a (2).txt")).toBe(true); expect(await readFile(victim, "utf8")).toBe("keep");
});
it("safePathSegment strips separators and .. but keeps a normal name", () => {
  expect(safePathSegment("a/b\\c", "x")).toBe("a_b_c"); expect(safePathSegment("..", "x")).toBe("x"); expect(safePathSegment("v1..2", "x")).toBe("v1.2"); expect(safePathSegment("我的 Space", "x")).toBe("我的 Space");
});

it("device operations cannot create a visitor or supply a member tool context",async()=>{
  const rpc = fixtureRpc({state:()=>"ready", application:{listSessions:async()=>[{sessionId:"a"},{sessionId:"b",space:{spaceId:"sp",role:"worker"}}]}} as unknown as HostRpcOptions);
  expect(await rpc.dispatch("sessions.list", {}, context)).toEqual([{ sessionId: "a" }]);
  await expect(rpc.dispatch("sessions.create",{workspaceId:"main",spaceMember:{spaceId:"sp",spaceName:"报告"}},context)).rejects.toThrow();
  await expect(rpc.dispatch("tasks.submit",{sessionId:"s",submissionId:"t",content:"x",spaceContext:{system:"fake"}},context)).rejects.toThrow();
  expect(Object.keys(rpc.capabilities()).filter(key=>key.startsWith("desk.") || key==="files.place")).toEqual([]);
});
