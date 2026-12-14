import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setup } from "./peer-fixture.js";
import { SpaceDeliveries } from "../deliveries.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function* chunks(text: string, size = 4) {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += size) yield new Uint8Array(bytes.subarray(at, at + size));
}

describe("files from the server go to received/<server name>/", () => {
  it("notifies only after a failed delivery record is recovered, once even on retry", async () => {
    const f = await setup();
    const { id } = f.detail.space;
    const { member } = await f.service.addMember(id, { agentId: f.agent.id, addedBy: "user" });
    const changes: string[] = [];
    f.service.observe(id, change => changes.push(change.type));
    const receive = () => f.service.receiveServerFile({
      binding: member.binding!, sessionId: "execution", deliveryId: "retry",
      name: "a.bin", size: 4, sha256: sha("same"), chunks: chunks("same"),
    });
    const spy = vi.spyOn(SpaceDeliveries.prototype, "record").mockRejectedValueOnce(new Error("crash"));
    try { await expect(receive()).rejects.toThrow("crash"); } finally { spy.mockRestore(); }
    expect(changes).not.toContain("library-changed");
    expect(await f.service.library(id)).toEqual([]);
    const recovered = await receive();
    expect(changes.filter(type => type === "library-changed")).toHaveLength(1);
    expect(await receive()).toEqual(recovered);
    expect(changes.filter(type => type === "library-changed")).toHaveLength(1);
  });

  it.each(["truncated", "wrong id", "missing size", "missing ready"])("isolates a damaged intent on restart (%s)", async damage => {
    const f = await setup();
    const { id } = f.detail.space;
    const { member } = await f.service.addMember(id, { agentId: f.agent.id, addedBy: "user" });
    const input = (deliveryId: string) => ({
      binding: member.binding!, sessionId: "execution", deliveryId,
      name: "a.bin", size: 4, sha256: sha("same"), chunks: chunks("same"),
    });
    const spy = vi.spyOn(SpaceDeliveries.prototype, "record").mockRejectedValue(new Error("crash"));
    try {
      for (const key of ["bad", "good"]) await expect(f.service.receiveServerFile(input(key))).rejects.toThrow("crash");
    } finally { spy.mockRestore(); }
    const intent = join(f.root, "spaces", id, "pending-deliveries", sha("bad") + ".json");
    const raw = await readFile(intent, "utf8");
    const item = JSON.parse(raw);
    if (damage === "wrong id") item.callId = "good";
    if (damage === "missing size") delete item.size;
    if (damage === "missing ready") delete item.ready;
    const damaged = damage === "truncated" ? raw.slice(0, 21) : JSON.stringify(item);
    await writeFile(intent, damaged);
    const next = await f.restart();
    try {
      expect(() => next.receivedFile(member.binding!, "bad")).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
      await expect(next.receiveServerFile(input("bad"))).rejects.toMatchObject({ kind: "CONFLICT" });
      expect(next.receivedFile(member.binding!, "good")?.path).toMatch(/a \(2\)\.bin$/);
      expect(await next.library(id)).toHaveLength(1);
      expect((await next.receiveServerFile(input("new"))).path).toMatch(/a \(3\)\.bin$/);
      expect(await readFile(intent, "utf8")).toBe(damaged);
      expect(await readFile(item.path, "utf8")).toBe("same");
      expect((await stat(item.staging)).ino).toBe((await stat(item.path)).ino);
    } finally { await next.dispose(); }
  });
  it.each(["linked", "absent", "replaced", "unconfirmed", "modified"])("checks placement before the first lookup after restart (%s)", async cut => {
    const f = await setup();
    const { id } = f.detail.space;
    const { member } = await f.service.addMember(id, { agentId: f.agent.id, addedBy: "user" });
    const input = {
      binding: member.binding!, sessionId: "execution", deliveryId: "second",
      name: "a.bin", size: 4, sha256: sha("same"), chunks: chunks("same"),
    };
    await f.service.receiveServerFile({ ...input, deliveryId: "first", chunks: chunks("same") });
    const spy = vi.spyOn(SpaceDeliveries.prototype, "record").mockRejectedValueOnce(new Error("crash"));
    try { await expect(f.service.receiveServerFile(input)).rejects.toThrow("crash"); } finally { spy.mockRestore(); }
    const dir = join(f.root, "spaces", id, "received", "测试服");
    const path = join(dir, "a (2).bin");
    const stageName = (await readdir(dir)).find(name => name.endsWith(".part"))!;
    const stage = join(dir, stageName);
    const replaced = cut === "replaced" || cut === "unconfirmed";
    if (cut === "absent" || replaced) await rename(stage, join(f.root, "removed"));
    if (replaced) await writeFile(stage, "same", { flag: "wx" });
    if (cut === "unconfirmed") {
      await rename(path, join(f.root, "original"));
      await writeFile(path, "same", { flag: "wx" });
    }
    if (cut === "modified") await writeFile(path, "edit");
    const inode = (await stat(path)).ino;
    const next = await f.restart();
    if (cut === "unconfirmed" || cut === "modified") {
      expect(() => next.receivedFile(input.binding, "second")).toThrow("Unable to confirm");
      await expect(next.receiveServerFile(input)).rejects.toMatchObject({ kind: "CONFLICT" });
      expect((await stat(path)).ino).toBe(inode);
      expect(await readFile(stage, "utf8")).toBe(cut === "modified" ? "edit" : "same");
      expect(await readdir(dir)).toHaveLength(3);
      expect(await next.library(id)).toHaveLength(1);
      await next.receiveServerFile({ ...input, deliveryId: "other", chunks: chunks("same") });
      expect(await next.library(id)).toHaveLength(2);
      await expect(next.receiveServerFile(input)).rejects.toMatchObject({ kind: "CONFLICT" });
      await next.dispose();
      return;
    }
    expect(next.receivedFile(input.binding, "second")).toEqual({ path, sha256: input.sha256, deliveryId: "second" });
    // The original stream is exhausted. A redownload would fail the digest check.
    expect(await next.receiveServerFile(input)).toEqual({ path, deliveryId: "second" });
    expect((await stat(path)).ino).toBe(inode);
    if (replaced) expect(await readFile(stage, "utf8")).toBe("same");
    expect((await readdir(dir)).sort()).toEqual([...(replaced ? [stageName] : []), "a (2).bin", "a.bin"]);
    expect(await readFile(path, "utf8")).toBe("same");
    expect(await next.library(id)).toHaveLength(2);
    await next.dispose();
  });
  it("writes the file, renames a duplicate before the extension, and records a delivery from the server", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    const receive = (name: string, text: string, deliveryId = randomUUID()) =>
      f.service.receiveServerFile({
        binding: member.binding!,
        sessionId: "execution",
        deliveryId,
        name,
        size: Buffer.byteLength(text),
        sha256: sha(text),
        chunks: chunks(text),
      });
    const changes: string[] = [];
    f.service.observe(space.id, change => changes.push(change.type));
    const one = await receive("report.md", "# one");
    expect(changes.filter(type => type === "library-changed")).toHaveLength(1);
    expect(await receive("report.md", "# one", one.deliveryId)).toEqual(one);
    expect(changes.filter(type => type === "library-changed")).toHaveLength(1);
    const two = await receive("report.md", "# two");
    expect(one.path).toBe(join(f.root, "spaces", space.id, "received", "测试服", "report.md"));
    expect(two.path).toBe(join(f.root, "spaces", space.id, "received", "测试服", "report (2).md"));
    expect(await readFile(two.path, "utf8")).toBe("# two");
    const library = await f.service.library(space.id);
    expect(library.map((e) => e.name).sort()).toEqual(["report (2).md", "report.md"]);
    expect(library[0]).toMatchObject({
      from: { hostId: "h1" },
      exists: true,
      deliveredBy: { role: "member", name: "测试服", removed: false },
    });
  });

  it("rejects a symlinked receive directory before writing any bytes", async () => {
    const f = await setup();
    const { id } = f.detail.space;
    const { member } = await f.service.addMember(id, { agentId: f.agent.id, addedBy: "user" });
    await symlink(f.root, join(f.root, "spaces", id, "received"), "junction");
    await expect(f.service.receiveServerFile({
      binding: member.binding!, sessionId: "execution", deliveryId: randomUUID(),
      name: "note.md", size: 1, sha256: sha("x"), chunks: chunks("x"),
    })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await f.service.library(id)).toEqual([]);
  });

  it("keeps a name that tries to climb out inside the server folder", async () => {
    const f = await setup();
    const { member } = await f.service.addMember(f.detail.space.id, { agentId: f.agent.id, addedBy: "user" });
    const result = await f.service.receiveServerFile({
      binding: member.binding!,
      sessionId: "execution",
      deliveryId: randomUUID(),
      name: "../../evil.md",
      size: 1,
      sha256: sha("x"),
      chunks: chunks("x"),
    });
    expect(result.path).toBe(join(f.root, "spaces", f.detail.space.id, "received", "测试服", "_.._evil.md"));
  });

  it("rejects a size or checksum mismatch and leaves nothing behind; a hand cannot send files", async () => {
    const f = await setup();
    const space = f.detail.space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    await expect(
      f.service.receiveServerFile({
        binding: member.binding!,
        sessionId: "execution",
        deliveryId: randomUUID(),
        name: "a.md",
        size: 3,
        sha256: sha("zzz"),
        chunks: chunks("abc"),
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      f.service.receiveServerFile({
        binding: member.binding!,
        sessionId: "execution",
        deliveryId: randomUUID(),
        name: "a.md",
        size: 5,
        sha256: sha("abc"),
        chunks: chunks("abc"),
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await f.service.library(space.id)).toEqual([]);
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    await expect(
      f.service.receiveServerFile({
        binding: member.binding!,
        sessionId: "execution",
        deliveryId: randomUUID(),
        name: "a.md",
        size: 3,
        sha256: sha("abc"),
        chunks: chunks("abc"),
      }),
    ).rejects.toMatchObject({ code: "SERVER_IS_HAND" });
  });
});

describe("coordinator send_file to a server member", () => {
  async function withWorkDir(useDefault = false) {
    const f = await setup();
    const dir = useDefault ? f.root : join(f.root, "work");
    await mkdir(dir, { recursive: true });
    const space = (await f.service.create({ name: "Files", ...(!useDefault ? { workDir: dir } : {}) })).space;
    const { member } = await f.service.addMember(space.id, { agentId: f.agent.id, addedBy: "user" });
    vi.spyOn(f.calls, "ensure").mockResolvedValue({ ...member.address!, sessionId: "execution" });
    const send = vi
      .spyOn(f.calls, "send")
      .mockImplementation(async (op) =>
        op.method === "file.place" ? { path: "/srv/actspace-received/Files/a.md" } : { id: "upload", offset: 0 },
      );
    return { f, dir, space, member, coordinator: space.coordinator.sessionId, send };
  }

  it.each([false, true])("checks the file and hands it to the port by name or id (default: %s)", async useDefault => {
    const { f, dir, space, member, coordinator } = await withWorkDir(useDefault);
    await writeFile(join(dir, "a.md"), "hello");
    expect(
      await f.service.sendFileToServer({ sessionId: coordinator, path: "a.md", to: "测试服", description: "文档" }),
    ).toEqual({ path: "/srv/actspace-received/Files/a.md", size: 5 });
    expect(f.calls.ensure).toHaveBeenCalledWith(member.binding);
    expect(f.calls.send).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: member.binding,
        sessionId: "execution",
        method: "file.upload",
        payload: { op: "begin", name: "a.md", size: 5, sha256: sha("hello") },
      }),
    );
    expect(f.calls.send).toHaveBeenCalledWith(
      expect.objectContaining({ method: "file.place", payload: { uploadId: "upload", spaceName: space.name } }),
    );
    await f.service.sendFileToServer({ sessionId: coordinator, path: join(dir, "a.md"), to: f.agent.id });
    expect(f.calls.ensure).toHaveBeenCalledTimes(2);
  });

  it("refuses a path outside the work directory, a symlink, a directory and a missing file", async () => {
    const { f, dir, coordinator } = await withWorkDir();
    await writeFile(join(f.root, "secret.txt"), "s");
    await symlink(f.root, join(dir, "link"), "junction");
    await mkdir(join(dir, "sub"));
    for (const path of [join(f.root, "secret.txt"), "../secret.txt", "link/secret.txt", "sub", "missing.md"])
      await expect(f.service.sendFileToServer({ sessionId: coordinator, path, to: "测试服" })).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
      });
    expect(f.calls.ensure).not.toHaveBeenCalled();
  });

  it("allows a library file outside the work directory, and refuses to / from the wrong members", async () => {
    const { f, space, member, coordinator } = await withWorkDir();
    const received = await f.service.receiveServerFile({
      binding: member.binding!,
      sessionId: "execution",
      deliveryId: randomUUID(),
      name: "r.md",
      size: 1,
      sha256: sha("x"),
      chunks: chunks("x"),
    });
    await f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: "测试服" });
    expect(f.calls.ensure).toHaveBeenCalledTimes(1);
    const local = f.detail.space.members[0]!;
    await expect(
      f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: local.agentId }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      f.service.sendFileToServer({ sessionId: member.sessionId, path: received.path, to: "测试服" }),
    ).rejects.toMatchObject({ code: "NOT_MEMBER" });
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    await expect(
      f.service.sendFileToServer({ sessionId: coordinator, path: received.path, to: "测试服" }),
    ).rejects.toMatchObject({ code: "SERVER_IS_HAND" });
  });

  it("fails fast when the server is offline, and lists open server members only", async () => {
    const { f, space, dir, coordinator } = await withWorkDir();
    await writeFile(join(dir, "a.md"), "hello");
    expect(f.service.openServerMembers(space.id).map((m) => m.name)).toEqual(["测试服"]);
    f.online.delete("h1");
    await expect(
      f.service.sendFileToServer({ sessionId: coordinator, path: "a.md", to: "测试服" }),
    ).rejects.toMatchObject({ code: "DELIVERY_FAILED" });
    await f.service.setServerMode(space.id, f.agent.id, "hand");
    expect(f.service.openServerMembers(space.id)).toEqual([]);
  });
});
