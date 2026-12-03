import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DESKTOP_APP_BUNDLE } from "@actspace/desktop-app";
import { defineBuiltinPluginManifest, publishPluginArtifact, type PluginArtifact } from "@actspace/cordis-adapter";
import type { Patch } from "@actspace/bundle";
import { assertHostPatchTargets, createProfileComposition, hostLoaderTable, hostTransportPatches, RUNTIME_PROFILE_IDS, TRUSTED_LOADER_ENTRIES, toolTransportPatches } from "./composition.js";
import { harnessArtifactRoot, loadHostSelection } from "./host-selection.js";
import { effectiveCatalog } from "../plugin-catalog.js";

const host = {
  hostKind: "desktop" as const,
  capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "renderer", "process"] as const,
  runtimeContract: "actspace.runtime.v2",
  invocationId: "composition-test",
};

describe("runtime profile composition", () => {
  it("keeps headless and desktop bundles distinct", () => {
    const headless = createProfileComposition(RUNTIME_PROFILE_IDS.headless, { ...host, hostKind: "cli-run" });
    const desktop = createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE });
    expect(headless.profileId).toBe(RUNTIME_PROFILE_IDS.headless);
    expect(desktop.profileId).toBe(RUNTIME_PROFILE_IDS.desktop);
    expect(headless.digest).not.toBe(desktop.digest);
    expect(headless.manifests.some((manifest) => manifest.pluginId === "actspace.headless")).toBe(true);
    expect(desktop.manifests.some((manifest) => manifest.pluginId === "actspace.desktop-app")).toBe(true);
  });

  it("uses the checked-in loader transport for every profile", () => {
    const composition = createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE });
    expect(composition.loaderConfig).toEqual({ profileId: RUNTIME_PROFILE_IDS.desktop, entries: TRUSTED_LOADER_ENTRIES });
    expect(TRUSTED_LOADER_ENTRIES).toContainEqual({ id: "context-texts", name: "@actspace/context-texts/plugin", inject: ["actspace.host.context-texts"] });
  });

  it("changes digest and disables only the selected tool transport", () => {
    const baseline = createProfileComposition(RUNTIME_PROFILE_IDS.headless, { ...host, hostKind: "cli-run" });
    const changed = createProfileComposition(RUNTIME_PROFILE_IDS.headless, { ...host, hostKind: "cli-run" }, { invocationPatch: { id: "disable-shell", provenance: "test", operations: [{ id: "shell", kind: "disable", target: "tools.shell-tools" }] } });
    expect(changed.digest).not.toBe(baseline.digest);
    expect(toolTransportPatches(changed).filter(item => item.disabled)).toEqual([{ id: "shell-tools", disabled: true }]);
    expect(changed.entries.find(entry => entry.entryId === "tools.filesystem-read")?.enabled).toBe(true);
  });


  it("turns a disabled Host plugin into a startup-only loader override", () => {
    const patch = { id: "plugin-switches", provenance: "test", operations: [{ id: "disable:english-learning", kind: "disable" as const, target: "english-learning" }] };
    expect(hostTransportPatches(createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE }))).toEqual([]);
    expect(hostTransportPatches(createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE, invocationPatch: patch }))).toEqual([{ id: "english-learning", disabled: true }]);
  });
});

const temps: string[] = [];
afterEach(async () => { await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

/** A bundle artifact `my-chat` holding a copy of 侧边对话, published where the launcher's selections point. */
async function sideChatCopy(): Promise<{ dataRoot: string; artifact: PluginArtifact; patch: Patch }> {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-host-selection-"));
  temps.push(dataRoot);
  const source = join(dataRoot, "source");
  await mkdir(join(source, "plugins/side-chat"), { recursive: true });
  await writeFile(join(source, "plugins/side-chat/plugin.js"), "export const name = 'custom-side-chat';\nexport const inject = ['session.runtime'];\nexport function apply() {}\n");
  const plugin = defineBuiltinPluginManifest({ pluginId: "custom.my-chat", version: "0.1.0", name: "my-chat", entry: { entryId: "custom.my-chat.side-chat", behavior: "./plugins/side-chat/plugin.js", required: false }, host: { required: [], optional: [] }, frontend: null, injects: ["session.runtime"], contributions: { services: ["side-chat"], tools: [], prompts: [], events: [] } });
  const artifact = await publishPluginArtifact({ sourceRoot: source, artifactRoot: harnessArtifactRoot(dataRoot), plugin, files: ["plugins/side-chat/plugin.js"] });
  const patch: Patch = { id: "custom-bundles-host", provenance: "harness-repo", operations: [{ id: "my-chat#1", kind: "replace", target: "english-learning", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" }] };
  return { dataRoot, artifact, patch };
}

describe("Host entries replaced by a selection", () => {
  const desktop = () => createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE });
  it("switches the built-in loader row off and inserts a row that loads the artifact's module", async () => {
    const { dataRoot, artifact, patch } = await sideChatCopy();
    const selection = await loadHostSelection(dataRoot, { commit: "c1", hostDigest: "h", bundles: { "my-chat": artifact.artifactId }, hostEntries: ["english-learning"], hostPatch: patch });
    expect(selection?.artifacts.map((item) => item.artifactId)).toEqual([artifact.artifactId]);
    expect(hostLoaderTable(selection).find((row) => row.entryId === "english-learning")).toMatchObject({ pluginId: "custom.my-chat", artifactId: artifact.artifactId, module: "./plugins/side-chat/plugin.js" });
    expect(hostTransportPatches(desktop(), selection)).toEqual([
      { id: "english-learning", disabled: true },
      { insert: [{ id: "custom-english-learning", name: pathToFileURL(join(artifact.root, "plugins/side-chat/plugin.js")).href, inject: ["session.runtime"] }] },
    ]);
    expect(() => hostTransportPatches(desktop(), { patch, artifacts: [] })).toThrow(`Missing artifact ${artifact.artifactId} for english-learning`);
  });

  it("a settings switch still wins over a replacement; disable and remove switch the row off; wrong targets are named", async () => {
    const { artifact, patch } = await sideChatCopy();
    const off = createProfileComposition(RUNTIME_PROFILE_IDS.desktop, host, { appBundle: DESKTOP_APP_BUNDLE, invocationPatch: { id: "desktop.plugin-switches", provenance: "desktop-settings", operations: [{ id: "disable:english-learning", kind: "disable", target: "english-learning" }] } });
    const english: Patch = { id: "custom-bundles-host", provenance: "harness-repo", operations: [{ id: "my-en#1", kind: "replace", target: "english-learning", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" }] };
    expect(hostTransportPatches(off, { patch: english, artifacts: [artifact] })).toEqual([{ id: "english-learning", disabled: true }]);
    const removeTwo: Patch = { id: "custom-bundles-host", provenance: "harness-repo", operations: [{ id: "profile#1", kind: "disable", target: "session-transcript" }, { id: "profile#2", kind: "remove", target: "headless-runner" }] };
    expect(hostTransportPatches(desktop(), { patch: removeTwo, artifacts: [] })).toEqual([{ id: "headless-runner", disabled: true }, { id: "session-transcript", disabled: true }]);
    expect(() => hostTransportPatches(desktop(), { patch: { ...patch, operations: [{ id: "x#1", kind: "disable", target: "no-such-row" }] }, artifacts: [] })).toThrow(/x#1 targets "no-such-row", which is not a Host entry\. Host entries: actspace-runtime, /);
  });

  it("a Host patch that touches a row living in each Harness is refused and names the fix", async () => {
    const { artifact, patch } = await sideChatCopy();
    for (const target of ["todo-projection", "side-chat", "session-checkpoint-policy", "harness-engineer-prompt", "context-texts"]) {
      for (const op of [{ kind: "replace", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" }, { kind: "disable" }, { kind: "remove" }] as const) {
        const moved: Patch = { ...patch, operations: [{ id: `moved#${target}`, target, ...op } as Patch["operations"][number]] };
        expect(() => hostTransportPatches(desktop(), { patch: moved, artifacts: [artifact] }), `${op.kind} ${target}`).toThrow(/改成在 harness 里装副本/);
        expect(() => hostTransportPatches(desktop(), { patch: moved, artifacts: [artifact] }), `${op.kind} ${target}`).toThrow(new RegExp(`targets "${target}"`));
      }
    }
    // A row that only the Host loads is still patchable.
    expect(hostTransportPatches(desktop(), { patch: { ...patch, operations: [{ id: "ok#1", kind: "disable", target: "headless-runner" }] }, artifacts: [] })).toEqual([{ id: "headless-runner", disabled: true }]);
  });

  it("loadHostSelection: nothing for a selection without Host changes; a missing artifact is named", async () => {
    const { dataRoot, patch } = await sideChatCopy();
    expect(await loadHostSelection(dataRoot, { commit: "c1", hostDigest: "h", bundles: {}, hostEntries: [] })).toBeUndefined();
    const missing = `sha256-${"0".repeat(64)}`;
    await expect(loadHostSelection(dataRoot, { commit: "c2", hostDigest: "h", bundles: {}, hostEntries: ["english-learning"], hostPatch: { ...patch, operations: [{ ...patch.operations[0]!, artifactId: missing } as Patch["operations"][number]] } })).rejects.toThrow(`Host selection c2: artifact ${missing} cannot be loaded`);
  });

  it("effectiveCatalog marks rows a bundle replaced or switched off", async () => {
    const { artifact, patch } = await sideChatCopy();
    const rows = effectiveCatalog([{ id: "custom-bundles", provenance: "harness-repo", operations: [{ id: "profile#1", kind: "disable", target: "web-tools" }] }, patch]);
    expect(rows.find((row) => row.id === "english-learning")?.replacedBy).toEqual({ bundle: "my-chat", artifactId: artifact.artifactId, manifestEntryId: "custom.my-chat.side-chat" });
    expect(rows.find((row) => row.id === "web-tools")?.disabledBy).toBe("profile");
    expect(rows.find((row) => row.id === "filesystem-read")).not.toHaveProperty("replacedBy");
  });
});


describe("assertHostPatchTargets", () => {
  const patch = (target: string): Patch => ({ id: "host", provenance: "harness-repo", operations: [{ id: "my-chat#1", kind: "disable", target }] });
  it("refuses Host patches that target rows Harnesses carry, naming the Harness-copy fix", () => {
    for (const target of ["side-chat", "todo-projection", "context-texts", "llm-service"]) expect(() => assertHostPatchTargets(patch(target)), target).toThrow("改成在 harness 里装副本");
    expect(() => assertHostPatchTargets(patch("side-chat"))).toThrow('bundle "my-chat"');
  });
  it("accepts Host-only rows", () => expect(() => assertHostPatchTargets(patch("english-learning"))).not.toThrow());
});
