import { describe, expect, it } from "vitest";
import { AGENT_AVATAR_COUNT, nextAgentAvatar, subagentAvatarNumber } from "../space/agent";

const all = Array.from({ length: AGENT_AVATAR_COUNT }, (_, index) => index + 1);

describe("nextAgentAvatar", () => {
  it("空名册从 1 号开始", () => {
    expect(nextAgentAvatar([])).toBe(1);
  });

  it("21 张各用过一次后回到 1 号", () => {
    expect(nextAgentAvatar(all)).toBe(1);
  });

  it("删掉 5 号后取 5 号", () => {
    expect(nextAgentAvatar(all.filter(value => value !== 5))).toBe(5);
  });

  it("0 和越界值不计入已用", () => {
    expect(nextAgentAvatar([0, 0, 0])).toBe(1);
    expect(nextAgentAvatar([1, 99, -3, 2.5])).toBe(2);
  });

  it("次数一样少时取小号", () => {
    expect(nextAgentAvatar([...all, ...all, 1])).toBe(2);
  });
});

describe("subagentAvatarNumber", () => {
  it("按序号取号，超过张数从头再来", () => {
    expect(subagentAvatarNumber(1)).toBe(1);
    expect(subagentAvatarNumber(21)).toBe(21);
    expect(subagentAvatarNumber(22)).toBe(1);
  });
});
