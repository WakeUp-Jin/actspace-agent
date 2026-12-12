import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { apply } from "@actspace/roster";
import { ServiceSettings } from "@actspace/settings";
import { HostMethodRegistry } from "@actspace/agent-host";
import { it, expect } from "vitest";

it.each([false, true])("serializes concurrent main updates with real settings (model first %s)", async modelFirst => {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-revision-"));
  const settings = await ServiceSettings.open(dataRoot, async () => {});
  const root = await createCordisRoot();
  try {
    const methods = new HostMethodRegistry(undefined, settings);
    root.context.provide?.("actspace.host.session", { dataRoot });
    root.context.provide?.("session.runtime", {});
    root.context.provide?.("actspace.host.settings", settings);
    root.context.provide?.("actspace.host.methods", methods);
    await root.mount("roster-race", ({ context }) => apply(context!));
    const update = (patch: object) => methods.resolve("agents.update")(
      { agentId: "agt_main", expectedRevision: settings.revision, patch },
      { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} });
    const patches = [{ name: "Home" }, { model: null }];
    if (modelFirst) patches.reverse();
    const results = await Promise.all(patches.map(patch => update(patch).catch(error => ({ ok: false, code: error.kind }))));
    expect(results).toContainEqual(expect.objectContaining({ ok: true }));
    expect(results).toContainEqual(expect.objectContaining({ ok: false, code: "CONFLICT" }));
    expect(await update({ description: "after" })).toMatchObject({ ok: true, value: { description: "after" } });
    const previous = settings.revision;
    await settings.commit(previous, ["models"], () => {});
    expect(settings.revision).not.toBe(previous);
  } finally {
    await root.dispose(); await settings.dispose(); await rm(dataRoot, { recursive: true, force: true });
  }
});
