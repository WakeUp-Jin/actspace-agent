import { createSessionProjectionService, type ProjectionContributor } from "@actspace/session-projection";
import { describe, expect, it } from "vitest";

const contributor = (id: string): ProjectionContributor => ({ id, register: registry => { registry.register({ key: id, stateVersion: 1, init: () => [], apply: state => state, view: state => state }); } });
const projected = (service: ReturnType<typeof createSessionProjectionService>) => { const registry = service.createRegistry(); service.applyContributors(registry, text => text, { seal: false }); return Object.keys(registry.stateVersions).sort(); };

/**
 * Decision (batch 3 wiring, replacing D2 item 14's "not supported"): after the first live Session the set of ids stays
 * open for NEW ids. An Agent's Harness may bring one; it applies to the Sessions opened or read from then on, cached reads
 * are rebuilt through their state versions, and it goes away with its last holder. An id that exists can be joined or left
 * by an Agent's Harness only with the same keys and state versions, and its implementation in use stays the incumbent's.
 */
describe("projection contributors of an Agent's Harness", () => {
  it("a new projection id from an Agent's Harness after the first live Session reaches later Sessions only; the base and other Agents keep their ids and holders", () => {
    const service = createSessionProjectionService();
    service.registerContributor(contributor("todo"), { harnessId: "main" });
    service.registerContributor(contributor("todo"), { harnessId: "agt_y" });
    // First live Session: the registry it holds is built from the ids known then.
    const live = service.createRegistry();
    service.applyContributors(live, text => text);
    const holders = service.contributorHolders();

    const leave = service.registerContributor(contributor("agent-x-only"), { harnessId: "agt_x" });
    // The Session that was already open keeps its registry; a Session opened or read now has the new id too.
    expect(Object.keys(live.stateVersions)).toEqual(["todo"]);
    expect(projected(service)).toEqual(["agent-x-only", "todo"]);
    // The base's and Y's holders did not move.
    expect(service.contributorHolders().get("todo")).toEqual(holders.get("todo"));
    expect(service.contributorHolders().get("agent-x-only")).toEqual(["agt_x"]);
    // The Agent's Harness leaving takes only its own id along.
    leave();
    expect(projected(service)).toEqual(["todo"]);
    expect(service.contributorHolders()).toEqual(holders);
  });

  it("an Agent cannot change an id that exists: it is refused with the reason, and the base's implementation is untouched", () => {
    const service = createSessionProjectionService();
    service.registerContributor(contributor("todo"), { harnessId: "main" });
    service.applyContributors(service.createRegistry(), text => text);
    const changed: ProjectionContributor = { id: "todo", register: registry => { registry.register({ key: "todo", stateVersion: 2, init: () => [], apply: state => state, view: state => state }); } };
    expect(() => service.registerContributor(changed, { harnessId: "agt_x" })).toThrow(/Projection id "todo" is already in use by Harness "main".*new id/);
    expect(service.contributorHolders().get("todo")).toEqual(["main"]);
    expect(projected(service)).toEqual(["todo"]);
  });

  it("an Agent's Harness may join and leave an id the Host already has without affecting the base's copy", () => {
    const service = createSessionProjectionService();
    const base = service.registerContributor(contributor("todo"), { harnessId: "main" });
    service.applyContributors(service.createRegistry(), text => text);
    const leave = service.registerContributor(contributor("todo"), { harnessId: "agt_x" });
    expect(service.contributorHolders().get("todo")).toEqual(["main", "agt_x"]);
    leave();
    expect(service.contributorHolders().get("todo")).toEqual(["main"]);
    expect(projected(service)).toEqual(["todo"]);
    base();
    // The id keeps its last implementation after every holder left, so a Session restored in between still projects.
    expect(projected(service)).toEqual(["todo"]);
  });

  it("before the first live Session a new id is accepted, from any Harness, and every Session sees it", () => {
    const service = createSessionProjectionService();
    service.registerContributor(contributor("todo"), { harnessId: "main" });
    // Reading history at startup does not close the door.
    expect(projected(service)).toEqual(["todo"]);
    service.registerContributor(contributor("agent-x-only"), { harnessId: "agt_x" });
    expect(projected(service)).toEqual(["agent-x-only", "todo"]);
  });
});
