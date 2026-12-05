import { describe, expect, it } from "vitest";
import { agentAvatarSource } from "../components/messages/AgentIdentity";
import { companionFor } from "../components/space/avatar/avatar-assets";

describe("子智能体头像按派出顺序取号", () => {
  it("有序号就按序号取图，前三个互不相同，和 id 无关", () => {
    const sources = [1, 2, 3].map((ordinal) => agentAvatarSource("same-id", ordinal));
    expect(new Set(sources).size).toBe(3);
    expect(sources[0]).toBe(companionFor(1));
    expect(agentAvatarSource("another-id", 2)).toBe(sources[1]);
  });

  it("超过 21 个从头再来", () => {
    expect(agentAvatarSource("x", 22)).toBe(companionFor(1));
  });

  it("没有序号的老数据退回 id 哈希，同一个 id 总是同一张", () => {
    expect(agentAvatarSource("legacy-child")).toBe(agentAvatarSource("legacy-child"));
  });
});
