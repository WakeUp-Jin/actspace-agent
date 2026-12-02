import { describe, expect, it } from "vitest";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { HAND_HOST_PORT_ID } from "../port.js";
import { apply, HAND_SERVICE, type HandService } from "../index.js";
import { manifest } from "../manifest.js";
import { portOf, sessionsOf } from "./fixtures.js";

describe("hand service lifecycle", () => {
  it("provides nothing without the Host's hand port (the desktop Host has none)", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("session.runtime", sessionsOf());
    await root.mount("hand-test", ({ context }) => { apply(context!); });
    try { expect(root.getService(HAND_SERVICE.id)).toBeUndefined(); } finally { await root.dispose(); }
  });

  it("publishes hand.service when the port is there, and stops it on dispose", async () => {
    const root = await createCordisRoot();
    root.context.provide?.(HAND_HOST_PORT_ID, portOf());
    root.context.provide?.("session.runtime", sessionsOf());
    await root.mount("hand-test", ({ context }) => { apply(context!); });
    const service = root.getService<HandService>("hand.service")!;
    expect(manifest.contributions.services).toEqual(["hand.service"]);
    expect(service).toBeDefined();
    // The main Harness comes through harness.control at call time; the service surface is what a Host holds.
    expect(service.isHandSession(service.handSessionId("d", "s"))).toBe(true);
    const seen: string[] = [];
    service.onToolsChanged(digest => seen.push(digest));
    await root.dispose();
    expect(seen).toEqual([]);
  });
});
