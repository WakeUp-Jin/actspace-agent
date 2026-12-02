import { describe, expect, it, vi } from "vitest";
import { ContextTextRegistry } from "../registry.js";
import type { ContextTextBundle, ContextTextRegistration } from "../types.js";

const registration = (text: string): ContextTextRegistration => ({ id: "system/test", text, variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
const bundle = (text: string): ContextTextBundle => ({ name: "test", order: 0, files: [{ entryId: "system/test", path: "context/system/test.md", mode: "append", text }] });

describe("default context text registry", () => {
  it("restores a still-live generation and ignores an old generation's disposal", () => {
    const texts = new ContextTextRegistry();
    const first = texts.register(registration("first"));
    const second = texts.register(registration("second"));
    const third = texts.register(registration("third"));
    first();
    expect(texts.get("system/test")).toBe("third");
    third();
    expect(texts.get("system/test")).toBe("second");
    second(); second();
    expect(texts.entry("system/test")).toBeUndefined();
    expect(() => texts.get("system/test")).toThrow(/Unknown/);
  });

  it("renders only declared templates and preserves non-template defaults exactly", () => {
    const texts = new ContextTextRegistry();
    texts.register(registration("\r\n{{literal}}  "));
    texts.register({ ...registration("{{name}} {{name}}"), id: "message/test", variables: ["name"] });
    expect(texts.get("system/test")).toBe("\r\n{{literal}}  ");
    expect(texts.get("message/test", { name: "{{another}}" })).toBe("{{another}} {{another}}");
    expect(() => texts.get("message/test")).toThrow(/name/);
  });

  it("publishes only visible changes and unsubscribe is independent of registrations", () => {
    const texts = new ContextTextRegistry(), listener = vi.fn();
    const unsubscribe = texts.subscribe(listener);
    const dispose = texts.register(registration("same"));
    const initial = texts.snapshot();
    const duplicate = texts.register(registration("same"));
    dispose();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(texts.snapshot()).toBe(initial);
    unsubscribe();
    duplicate();
    expect(texts.snapshot().version).toBeGreaterThan(initial.version);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("copies registration inputs and returns immutable, stable summaries and details", () => {
    const texts = new ContextTextRegistry();
    const input = { ...registration("default"), variables: [] as string[] };
    texts.register(input);
    input.text = "mutated"; input.variables.push("oops");
    expect(texts.get("system/test")).toBe("default");
    expect(texts.list()).toBe(texts.list());
    expect(texts.list("message/")).toEqual([]);
    expect(texts.entry("system/test")).toMatchObject({ defaultLength: 7, finalText: "default", residentDelta: 0, contributions: [], warnings: [] });
    expect(Object.isFrozen(texts.entry("system/test")!.owner)).toBe(true);
    expect(() => (texts.list() as unknown[]).pop()).toThrow();
    expect(() => { (texts.entry("system/test")!.variables as string[]).push("oops"); }).toThrow();
  });

  it("keeps bundle batches independent and leaves default requests unchanged", () => {
    const texts = new ContextTextRegistry();
    texts.register(registration("default"));
    const first = texts.registerBundles([bundle("one")], { residentLimit: 10 });
    const second = texts.registerBundles([bundle("two")], { residentLimit: 20 });
    first();
    expect(texts.snapshot().bundles[0]!.files[0]!.text).toBe("two");
    expect(texts.snapshot().resident).toEqual({ used: 3, limit: 20 });
    expect(texts.get("system/test")).toBe("default\n\ntwo");
    second();
    expect(texts.snapshot().bundles).toEqual([]);
  });

  it("previews with the live rules without changing state or notifying subscribers", () => {
    const texts = new ContextTextRegistry(), listener = vi.fn();
    texts.register(registration("default"));
    texts.registerBundles([], { residentLimit: 100 });
    texts.subscribe(listener);
    const before = texts.snapshot(), candidate = [{ ...bundle("candidate"), root: "/artifacts/candidate" }];
    const preview = texts.preview(candidate, { warnings: [{ code: "invalid-file", message: "draft warning" }] });
    expect(preview.get("system/test")).toBe("default\n\ncandidate");
    expect(preview.entry("system/test")!.appendedBy).toEqual(["test"]);
    expect(preview.snapshot()).toMatchObject({ bundles: candidate, resident: { used: 9, limit: 100 }, warnings: [{ message: "draft warning" }] });
    expect(Object.keys(preview).sort()).toEqual(["entry", "get", "list", "snapshot"]);
    expect(texts.snapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    texts.register(registration("new generation"));
    expect(preview.get("system/test")).toBe("default\n\ncandidate");
    expect(Object.isFrozen(preview.snapshot().bundles[0]!.files[0])).toBe(true);
    const withdraw = texts.registerBundles(candidate);
    expect(texts.snapshot().bundles[0]!.root).toBe(preview.snapshot().bundles[0]!.root);
    withdraw();
    expect(texts.snapshot().bundles).toEqual([]);
  });

  it("rejects invalid ids and limits before changing state", () => {
    const texts = new ContextTextRegistry();
    const before = texts.snapshot();
    expect(() => texts.register({ ...registration("bad"), id: "../bad" })).toThrow(/Invalid/);
    for (const residentLimit of [-1, 0.5, Infinity]) {
      expect(() => texts.registerBundles([], { residentLimit })).toThrow(/limit/);
      expect(() => texts.preview([], { residentLimit })).toThrow(/limit/);
    }
    expect(texts.snapshot()).toBe(before);
  });
});
