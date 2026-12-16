import { describe, expect, it } from "vitest";
import { isSubagentBlockedTool, runtimeReadOnlyToolNames, subagentToolNames } from "../preset.js";

const registered = ["read_file", "list_directory", "grep", "glob", "web_search", "deep_search", "send_message", "agent"];

describe("subagentToolNames", () => {
  it("never gives a subagent the four plugin edit tools", () => {
    const edits = ["harness_inspect", "plugin_edit_start", "plugin_edit_copy", "plugin_edit_submit", "plugin_edit_discard"];
    const parent = ["read_file", ...edits];
    expect(subagentToolNames("general", parent, [...registered, ...edits])).toEqual(["read_file", "send_message"]);
    expect(subagentToolNames("explore", parent, [...registered, ...edits])).not.toEqual(expect.arrayContaining(edits.slice(0, 1)));
  });

  it("gives general subagents deep_search when the parent allows it, never explore", () => {
    const parent = ["read_file", "web_search", "deep_search", "agent"];
    expect(subagentToolNames("general", parent, registered)).toEqual(["deep_search", "read_file", "send_message", "web_search"]);
    expect(subagentToolNames("explore", parent, registered)).not.toContain("deep_search");
  });

  it("leaves deep_search out of both presets when it is hidden from the registered list", () => {
    const parent = ["read_file", "deep_search"];
    const hidden = registered.filter(name => name !== "deep_search");
    expect(subagentToolNames("general", parent, hidden)).toEqual(["read_file", "send_message"]);
    expect(subagentToolNames("explore", parent, hidden)).not.toContain("deep_search");
  });

  it("gives general subagents read_document when the parent allows it, never explore", () => {
    const withDocument = [...registered, "read_document"];
    const parent = ["read_file", "read_document"];
    expect(subagentToolNames("general", parent, withDocument)).toContain("read_document");
    expect(subagentToolNames("explore", parent, withDocument)).not.toContain("read_document");
  });

  it("leaves read_document out of both presets when it is hidden from the registered list", () => {
    const parent = ["read_file", "read_document"];
    expect(subagentToolNames("general", parent, registered)).not.toContain("read_document");
    expect(subagentToolNames("explore", parent, registered)).not.toContain("read_document");
  });

  describe("remote tools (a connected server's run-time proxy tools)", () => {
    const remote = ["ubuntu-dev__read", "ubuntu-dev__grep", "ubuntu-dev__bash"];
    const withRemote = [...registered, ...remote];
    const readOnly = ["ubuntu-dev__read", "ubuntu-dev__grep"];

    it("adds the parent's visible read-only remote tools to explore, and not the ones that run or write", () => {
      const parent = ["read_file", ...remote];
      expect(subagentToolNames("explore", parent, withRemote, readOnly)).toEqual(["glob", "grep", "list_directory", "read_file", "send_message", "ubuntu-dev__grep", "ubuntu-dev__read"]);
    });

    it("leaves a remote tool out of explore when the parent cannot see it or it is no longer registered", () => {
      expect(subagentToolNames("explore", ["read_file", "ubuntu-dev__read"], withRemote, readOnly)).not.toContain("ubuntu-dev__grep");
      expect(subagentToolNames("explore", ["ubuntu-dev__read"], registered, readOnly)).not.toContain("ubuntu-dev__read");
    });

    it("general takes every remote tool its parent allows, with no extra list", () => {
      expect(subagentToolNames("general", ["read_file", ...remote], withRemote)).toEqual(["read_file", "send_message", ...remote].sort());
    });

    it("picks read-only remote tools from definitions: plugin id, read-only concurrency and read effects only", () => {
      const definition = (name: string, pluginId: string, concurrency: string, mode: string) => ({ name, pluginId, concurrency, effects: [{ mode }] });
      expect(runtimeReadOnlyToolNames([
        definition("ubuntu-dev__read", "actspace.tool-remote-hand", "read-only", "read"),
        definition("ubuntu-dev__bash", "actspace.tool-remote-hand", "exclusive", "execute"),
        definition("ubuntu-dev__mix", "actspace.tool-remote-hand", "read-only", "use"),
        definition("read_file", "actspace.tool-fs-read", "read-only", "read"),
      ])).toEqual(["ubuntu-dev__read"]);
    });

    it("picks the tools of a real server's hand.tools list: file reads are declared as `filesystem.read` / `use`", () => {
      const REMOTE = "actspace.tool-remote-hand";
      const fsRead = [{ capabilityId: "filesystem.read", mode: "use", resourceScope: "workspace" }];
      const real = (name: string, concurrency: string, effects: readonly { capabilityId: string; mode: string; resourceScope: string | null }[]) => ({ name: `e17fb613aa5e__${name}`, pluginId: REMOTE, concurrency, effects });
      const names = runtimeReadOnlyToolNames([
        real("read_file", "read-only", fsRead), real("list_directory", "read-only", fsRead), real("grep", "read-only", fsRead), real("glob", "read-only", fsRead),
        real("bash", "exclusive", [{ capabilityId: "process", mode: "execute", resourceScope: "workspace" }]),
        real("write_file", "exclusive", [{ capabilityId: "filesystem.write", mode: "write", resourceScope: "workspace" }]),
        real("web_search", "read-only", [{ capabilityId: "network.http", mode: "use", resourceScope: null }]),
        real("task_list", "read-only", []), real("task_output", "read-only", []),
      ]);
      expect(names).toEqual(["e17fb613aa5e__read_file", "e17fb613aa5e__list_directory", "e17fb613aa5e__grep", "e17fb613aa5e__glob"]);
      const all = [...registered, ...names, "e17fb613aa5e__task_list", "e17fb613aa5e__bash"];
      expect(subagentToolNames("explore", [...all], all, names)).toEqual(["e17fb613aa5e__glob", "e17fb613aa5e__grep", "e17fb613aa5e__list_directory", "e17fb613aa5e__read_file", "glob", "grep", "list_directory", "read_file", "send_message"]);
    });

    it("blocks a server's task_* tools the same as the local ones, for general too", () => {
      const all = ["read_file", "send_message", "e17fb613aa5e__task_list", "e17fb613aa5e__task_output", "e17fb613aa5e__bash"];
      expect(subagentToolNames("general", all, all)).toEqual(["e17fb613aa5e__bash", "read_file", "send_message"]);
      expect(isSubagentBlockedTool("e17fb613aa5e__task_list")).toBe(true);
      expect(isSubagentBlockedTool("e17fb613aa5e__bash")).toBe(false);
    });
  });
});
