import type { HostsStore } from "../../connection/hosts-store";
import { FakeHostsStore, fakeClient, fakeConnection } from "../../test/helpers/fake-session";
import { createSessionWithMessage } from "../create-session-with-message";

it("creates on the requested server's first workspace and submits with defaults", async () => {
  const a = fakeClient(() => { throw new Error("wrong server"); });
  const b = fakeClient(method => method === "sessions.create" ? { sessionId: "created" } : null);
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const result = await createSessionWithMessage(store as unknown as HostsStore, "b", " 指令 ");
  expect(result).toEqual({ ok: true, sessionId: "created" });
  expect(a.calls).toEqual([]);
  expect(b.calls[0]).toEqual({ method: "sessions.create", params: { workspaceId: "main" } });
  expect(b.calls[1]).toEqual({ method: "tasks.submit", params: { sessionId: "created", content: "指令", submissionId: expect.any(String) } });
});
it.each(["sessions.create", "tasks.submit"])("returns a reason when %s fails", async failing => {
  const client = fakeClient(method => { if (method === failing) throw new Error("原因"); return { sessionId: "s1" }; });
  const store = new FakeHostsStore(fakeConnection(client));
  expect(await createSessionWithMessage(store as unknown as HostsStore, "h1", "hello")).toEqual({ ok: false, message: `${failing === "sessions.create" ? "创建会话" : "发送消息"}失败：原因` });
  expect(client.calls).toHaveLength(failing === "sessions.create" ? 1 : 2);
  expect(store.errors).toEqual([{ hostId: "h1", error: expect.any(Error) }]);
});
it("rejects empty input, disconnected servers, hand servers and maintenance without creating", async () => {
  const client = fakeClient(() => null), connection = fakeConnection(client), store = new FakeHostsStore(connection);
  expect(await createSessionWithMessage(store as unknown as HostsStore, "h1", " ")).toMatchObject({ ok: false });
  expect(await createSessionWithMessage(store as unknown as HostsStore, "missing", "hi")).toMatchObject({ ok: false });
  store.set({ ...connection, description: { ...connection.description, role: "hand" } });
  expect(await createSessionWithMessage(store as unknown as HostsStore, "h1", "hi")).toEqual({ ok: false, message: "这台服务器还没配置模型" });
  store.set(connection, true);
  expect(await createSessionWithMessage(store as unknown as HostsStore, "h1", "hi")).toEqual({ ok: false, message: "服务器维护中，暂时不能发送" });
  expect(client.calls).toEqual([]);
});
