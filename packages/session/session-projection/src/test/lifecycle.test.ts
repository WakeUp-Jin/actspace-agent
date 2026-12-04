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

  it("applies registered contributors before restore and accepts a new id afterwards for the sessions that come later", () => {
    const service = createSessionProjectionService();
    const dispose = service.registerContributor({ id: "todo", register: registry => {
      registry.register({ key: "todos", stateVersion: 1, init: () => [], apply: state => state, view: state => state });
    } });
    const registry = service.createRegistry();
    service.applyContributors(registry, text => text);
    expect(registry.stateVersions.todos).toBe(1);
    const leaveLate = service.registerContributor({ id: "late", register: registry => {
      registry.register({ key: "lateKey", stateVersion: 1, init: () => 0, apply: state => state, view: state => state });
    } });
    // The registry built before the late id is unchanged; the next one has it, and its state versions differ so a cached read is rebuilt.
    expect(registry.stateVersions).toEqual({ todos: 1 });
    const later = service.createRegistry();
    service.applyContributors(later, text => text);
    expect(later.stateVersions).toEqual({ lateKey: 1, todos: 1 });
    leaveLate();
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
    expect(() => service.registerContributor({ id: "after-live", register: () => undefined })).not.toThrow();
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
      applied.length = 0; // Joining a second Harness probed both copies once to compare their keys; only real applies count here.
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

    it("after the first restore a Harness can join or leave an existing id and can add a new one", () => {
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
      expect(() => service.registerContributor(define("new", [], "x"), { harnessId: "main" })).not.toThrow();
    });

    describe("a new id after the first live Session (an Agent's own projection)", () => {
      const counter = (id: string, stateVersion = 1) => ({ id, register: (registry: import("../registry.js").SessionProjectionRegistry) => {
        registry.register({ key: id, stateVersion, init: () => 0, apply: state => state + 1, view: state => state });
      } });
      const live = (service: ReturnType<typeof createSessionProjectionService>) => {
        const registry = service.createRegistry();
        service.applyContributors(registry, text => text);
        return registry;
      };

      it("applies to sessions opened afterwards, leaves earlier registries alone, and is dropped with its last holder", () => {
        const service = createSessionProjectionService();
        service.registerContributor(counter("todos"), { harnessId: "main" });
        const before = live(service);
        const leave = service.registerContributor(counter("agent-x-only"), { harnessId: "agt_x" });
        // A cached read built from `before` has other state versions than a new registry: it is rebuilt, never reused.
        expect(before.stateVersions).toEqual({ todos: 1 });
        expect(JSON.stringify(live(service).stateVersions)).not.toBe(JSON.stringify(before.stateVersions));
        expect(Object.keys(live(service).stateVersions).sort()).toEqual(["agent-x-only", "todos"]);
        expect(service.contributorHolders().get("agent-x-only")).toEqual(["agt_x"]);
        leave();
        expect(service.contributorHolders().has("agent-x-only")).toBe(false);
        expect(Object.keys(live(service).stateVersions)).toEqual(["todos"]);
        // The base's own id is never dropped just because an Agent joined and left it.
        expect(service.contributorHolders().get("todos")).toEqual(["main"]);
      });

      it("refuses an Agent that changes an existing id and says why; the incumbent implementation is untouched", () => {
        const service = createSessionProjectionService();
        const applied: string[] = [];
        const incumbent = { id: "todos", register: (registry: import("../registry.js").SessionProjectionRegistry) => {
          applied.push("main");
          registry.register({ key: "todos", stateVersion: 1, init: () => 0, apply: state => state, view: state => state });
        } };
        service.registerContributor(incumbent, { harnessId: "main" });
        live(service);
        expect(() => service.registerContributor(counter("todos", 2), { harnessId: "agt_x" })).toThrow(/already in use by Harness "main".*new id/);
        expect(() => service.registerContributor({ id: "todos", register: registry => {
          registry.register({ key: "todos-renamed", stateVersion: 1, init: () => 0, apply: state => state, view: state => state });
        } }, { harnessId: "agt_x" })).toThrow(/already in use/);
        expect(service.contributorHolders().get("todos")).toEqual(["main"]);
        // The same shape may join; it never replaces the implementation in use.
        const join = service.registerContributor(counter("todos"), { harnessId: "agt_y" });
        applied.length = 0;
        live(service);
        expect(applied).toEqual(["main"]);
        join();
      });

      it("keeps a pre-seal id's last implementation but not an id that only an Agent brought", () => {
        const service = createSessionProjectionService();
        const leaveBase = service.registerContributor(counter("todos"), { harnessId: "main" });
        live(service);
        const leaveAgent = service.registerContributor(counter("agent-x-only"), { harnessId: "agt_x" });
        leaveBase();
        leaveAgent();
        expect(Object.keys(live(service).stateVersions)).toEqual(["todos"]);
      });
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
