import { describe, expect, it } from "vitest";
import { SERVER_MEMBER_FALLBACK, buildRemotePrompt, createRemotePromptState } from "../index.js";

const info = { spaceId: "sp", spaceName: "S", instructions: "do it", role: "worker" as const, archived: false, self: { agentId: "agt_srv_h", name: "测试服" }, members: [{ agentId: "agt_srv_h", name: "测试服", description: "", local: false }], version: 1 };
const board = (version = 1) => ({ read: async () => undefined as never, noticeDigest: () => ({ version, notices: version === 0 ? [] : [{ id: "n1", author: { kind: "coordinator" as const }, text: "hello", createdAt: "t" }] }) as never });

describe("remote prompt", () => {
  it("gives role, the fixed server sentence and the Space context; notices only when changed", async () => {
    const state = createRemotePromptState();
    const ports = { spaces: { sessionContext: () => info }, board: board(), state };
    const first = await buildRemotePrompt("ses", ports);
    expect(first?.system).toContain(SERVER_MEMBER_FALLBACK);
    expect(first?.system).toContain("当前 Space：S");
    expect(first?.notices).toContain("hello");
    expect((await buildRemotePrompt("ses", ports))?.notices).toBeUndefined();
  });
  it("gives nothing outside a live Space", async () => {
    const ports = { spaces: { sessionContext: () => ({ ...info, archived: true }) }, board: board(), state: createRemotePromptState() };
    expect(await buildRemotePrompt("ses", ports)).toBeUndefined();
    expect(await buildRemotePrompt("ses", { ...ports, spaces: { sessionContext: () => undefined } })).toBeUndefined();
  });
});
