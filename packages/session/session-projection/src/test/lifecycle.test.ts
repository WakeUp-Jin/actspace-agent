import { CordisContextClass } from "@actspace/cordis-adapter";
import { describe, expect, it } from "vitest";
import { apply, createSessionProjectionService } from "../plugin.js";

describe("session projection plugin", () => {
  it("sorts contributors, rejects duplicate ids and keys, and removes an unmounted contribution", () => {
    const service = createSessionProjectionService();
    const order: string[] = [];
    const define = (id: string, key: string) => ({ id, register: (registry: import("../registry.js").SessionProjectionRegistry) => {
      order.push(id);
      registry.register({ key, stateVersion: 1, init: () => [], apply: state => state, view: state => state });
    } });
    service.registerContributor(define("z", "z"));
    const unmount = service.registerContributor(define("temporary", "temporary"));
    unmount();
    service.registerContributor(define("a", "a"));
    expect(() => service.registerContributor(define("a", "other"))).toThrow(/Duplicate/);
    const registry = service.createRegistry();
    service.applyContributors(registry, text => text);
    expect(order).toEqual(["a", "z"]);
    expect(registry.stateVersions).toEqual({ a: 1, z: 1 });
    const duplicate = createSessionProjectionService();
    duplicate.registerContributor(define("a", "same"));
    duplicate.registerContributor(define("b", "same"));
    expect(() => duplicate.applyContributors(duplicate.createRegistry(), text => text)).toThrow(/Duplicate projection key/);
  });

  it("applies registered contributors before restore and rejects late registration", () => {
    const service = createSessionProjectionService();
    const dispose = service.registerContributor({ id: "todo", register: registry => {
      registry.register({ key: "todos", stateVersion: 1, init: () => [], apply: state => state, view: state => state });
    } });
    const registry = service.createRegistry();
    service.applyContributors(registry, text => text);
    expect(registry.stateVersions.todos).toBe(1);
    expect(() => service.registerContributor({ id: "late", register: () => undefined })).toThrow("before restoring sessions");
    dispose();
  });
  it("a read-only apply (summaries at startup) does not close the set of ids", () => {
    const service = createSessionProjectionService();
    service.applyContributors(service.createRegistry(), text => text, { seal: false });
    const dispose = service.registerContributor({ id: "early-harness", register: registry => {
      registry.register({ key: "late", stateVersion: 1, init: () => 0, apply: state => state, view: state => state });
    } }, { harnessId: "main" });
    const live = service.createRegistry();
    service.applyContributors(live, text => text);
    expect(live.stateVersions.late).toBe(1);
    expect(() => service.registerContributor({ id: "after-live", register: () => undefined })).toThrow("before restoring sessions");
    dispose();
  });
  it("publishes deterministic projection service and disposes", async () => {
    const ctx = new CordisContextClass();
    await ctx.plugin({ apply: inner => apply(inner as never) });
    expect(ctx.get("session.projection")).toBeDefined();
    expect((ctx.get("session.projection") as ReturnType<typeof createSessionProjectionService>).createRegistry()).toBeDefined();
    await ctx.fiber.dispose();
  });

  describe("Harness holders", () => {
    const define = (id: string, applied: string[], mark: string) => ({ id, register: (registry: import("../registry.js").SessionProjectionRegistry) => {
      applied.push(mark);
      registry.register({ key: id, stateVersion: 1, init: () => [], apply: state => state, view: state => state });
    } });

    it("several Harnesses hold one contributor id; it stays while any of them does", () => {
      const service = createSessionProjectionService();
      const applied: string[] = [];
      const leaveA = service.registerContributor(define("todos", applied, "a"), { harnessId: "main" });
      const leaveB = service.registerContributor(define("todos", applied, "b"), { harnessId: "agt_1" });
      expect(service.contributorHolders().get("todos")).toEqual(["main", "agt_1"]);
      leaveA();
      expect(service.contributorHolders().get("todos")).toEqual(["agt_1"]);
      service.applyContributors(service.createRegistry(), text => text);
      expect(applied).toEqual(["b"]);
      leaveB();
      expect(service.contributorHolders().has("todos")).toBe(true);
    });

    it("removes an id when its last Harness leaves before the first restore", () => {
      const service = createSessionProjectionService();
      const leave = service.registerContributor(define("todos", [], "a"), { harnessId: "main" });
      leave();
      expect(service.contributorHolders().has("todos")).toBe(false);
    });

    it("after the first restore a Harness can join or leave an existing id but not add a new one", () => {
      const service = createSessionProjectionService();
      const applied: string[] = [];
      const leave = service.registerContributor(define("todos", applied, "first"), { harnessId: "main" });
      service.applyContributors(service.createRegistry(), text => text);
      leave();
      // The last implementation stays while nobody holds the id, so a restore between two generations still projects.
      service.applyContributors(service.createRegistry(), text => text);
      expect(applied).toEqual(["first", "first"]);
      service.registerContributor(define("todos", applied, "second"), { harnessId: "main" });
      service.applyContributors(service.createRegistry(), text => text);
      expect(applied.at(-1)).toBe("second");
      expect(() => service.registerContributor(define("new", [], "x"), { harnessId: "main" })).toThrow("before restoring sessions");
    });

    it("a Host row and a Harness copy cannot share an id", () => {
      const service = createSessionProjectionService();
      service.registerContributor(define("todos", [], "host"));
      expect(() => service.registerContributor(define("todos", [], "copy"), { harnessId: "main" })).toThrow(/Duplicate/);
      const other = createSessionProjectionService();
      other.registerContributor(define("todos", [], "copy"), { harnessId: "main" });
      expect(() => other.registerContributor(define("todos", [], "host"))).toThrow(/Duplicate/);
    });
  });
});
