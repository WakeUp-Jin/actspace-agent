import { describe, expect, it } from "vitest";
import { resolveSessionWorkspaceRoot, type SessionHeaderV1, type SessionJournal } from "../index.js";

describe("resolveSessionWorkspaceRoot", () => {
  it("projects under a key registered with Symbol.for, so a copied plugin reads the same projection", () => {
    const keys: symbol[] = [];
    const journal = { project: (key: symbol, init: () => unknown) => { keys.push(key); return init(); } } as unknown as SessionJournal;
    expect(resolveSessionWorkspaceRoot({ cwd: "/work" } as SessionHeaderV1, journal)).toBe("/work");
    expect(keys).toHaveLength(1);
    expect(Symbol.keyFor(keys[0]!)).toBe("actspace.workspace-root");
  });
});
