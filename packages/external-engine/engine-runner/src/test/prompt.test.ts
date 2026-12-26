import { expect, it } from "vitest";
import { buildEnginePrompt, createEnginePromptState } from "../index.js";

function ports(state: ReturnType<typeof createEnginePromptState>, reads: string[]) {
  const info = { spaceId: "space-1", archived: false, members: [], spaceName: "S", instructions: "旧的", workdir: "/tmp", self: { agentId: "a", name: "A" } };
  return {
    state,
    // The file is read again before the prompt is built: what the engine gets is what the file says now.
    spaces: { sessionContext: () => info as never, syncInstructions: async (spaceId: string) => { if (spaceId === "space-1") info.instructions = "产物放 out/"; } },
    board: {
      read: async (spaceId: string) => { reads.push(spaceId); return {} as never; },
      noticeDigest: () => ({ version: 1, notices: [] }) as never,
    },
  };
}

it("keeps notice and board-read records in the state the caller holds, not in the module", async () => {
  const reads: string[] = [];
  const first = createEnginePromptState();
  const one = await buildEnginePrompt("s1", ports(first, reads));
  const again = await buildEnginePrompt("s1", ports(first, reads));
  expect(one.commands).toBe(true);
  // An engine has no rule sections: the Space instructions ride in the text appended to its system prompt.
  expect(one.system).toContain("Space 指令（所有成员都要遵守）：\n产物放 out/\n");
  expect(one.system).not.toContain("旧的");
  expect(one.notices).toBeTypeOf("string");
  expect(again.notices).toBeUndefined();
  expect(reads).toEqual(["space-1"]);
  const other = await buildEnginePrompt("s1", ports(createEnginePromptState(), reads));
  expect(other.notices).toBeTypeOf("string");
  expect(reads).toEqual(["space-1", "space-1"]);
});
