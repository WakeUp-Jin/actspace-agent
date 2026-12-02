import { describe, expect, it } from "vitest";
import { checkProxyToolName, makeServerPrefix, proxyToolName, splitProxyToolName } from "../naming.js";

describe("proxy tool names", () => {
  it("joins prefix and tool with two underscores and splits at the first pair", () => {
    expect(proxyToolName("ubuntu-dev", "bash")).toBe("ubuntu-dev__bash");
    expect(splitProxyToolName("ubuntu-dev__web_fetch")).toEqual({ prefix: "ubuntu-dev", tool: "web_fetch" });
    expect(splitProxyToolName("bash")).toBeUndefined();
  });

  it("keeps a name of exactly 64 characters and drops 65", () => {
    const prefix = "a".repeat(16);
    expect(checkProxyToolName(prefix, "t".repeat(64 - 18))).toMatchObject({ ok: true });
    expect(checkProxyToolName(prefix, "t".repeat(64 - 18 + 1))).toMatchObject({ ok: false, reason: "too-long" });
  });

  it("rejects tool names that are not legal tool names", () => {
    expect(checkProxyToolName("h1", "bad name")).toMatchObject({ ok: false, reason: "invalid-name" });
  });

  it("builds a prefix of lowercase letters, digits and dashes, at most 16 characters", () => {
    expect(makeServerPrefix("Ubuntu Dev", [])).toBe("ubuntudev");
    expect(makeServerPrefix("My-Very-Long-Server-Name-01", [])).toBe("my-very-long-ser");
    expect(makeServerPrefix("prod_db.1", [])).toBe("proddb1");
  });

  it("makes prefixes unique and falls back to h1, h2 when nothing is left", () => {
    expect(makeServerPrefix("web", ["web"])).toBe("web-2");
    expect(makeServerPrefix("web", ["web", "web-2"])).toBe("web-3");
    expect(makeServerPrefix("a".repeat(20), ["a".repeat(16)])).toBe(`${"a".repeat(14)}-2`);
    expect(makeServerPrefix("服务器", [])).toBe("h1");
    expect(makeServerPrefix("---", ["h1"])).toBe("h2");
  });
});
