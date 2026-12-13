import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ApprovalActions,
  ApprovalReason,
  compactApprovalDir,
  getApprovalReasonNotes,
  getCommandPrefixGrant,
  splitApprovalPath,
  submitApprovalDecision,
  useApprovalDecision,
  useCommandPrefixGrantSuggestion,
} from "../components/messages/ApprovalParts";
import { legacyRunTarget } from "./helpers/workbench";
import { RunTargetContext } from "../target/run-target-context";
import type { RunTarget } from "../target/run-target";
import { setupBridge } from "./helpers/bridge";

describe("approval path formatting", () => {
  it("splits the base name from its directory", () => {
    expect(splitApprovalPath("/private/tmp/scope/beta.txt")).toEqual({ dir: "/private/tmp/scope/", base: "beta.txt" });
    expect(splitApprovalPath("notes.md")).toEqual({ dir: "", base: "notes.md" });
    expect(splitApprovalPath("/tmp/other-repo/src/")).toEqual({ dir: "/tmp/other-repo/", base: "src" });
  });

  it("folds the middle of long directories and keeps short ones intact", () => {
    expect(compactApprovalDir("/private/tmp/actspace-acceptance-20260925/scope/")).toBe("/private/tmp/…/scope/");
    expect(compactApprovalDir("apps/desktop/src/renderer/components/")).toBe("apps/desktop/…/components/");
    expect(compactApprovalDir("docs/histories/")).toBe("docs/histories/");
    expect(compactApprovalDir("/a-very-long-directory-name/another-long-directory/")).toBe("/a-very-long-directory-name/another-long-directory/");
  });
});

describe("approval reason mapping", () => {
  it("hides known Runtime reasons and generic prompts", () => {
    expect(getApprovalReasonNotes("The requested file is outside the workspace.\nAllow this file to be deleted once?")).toEqual([]);
    expect(getApprovalReasonNotes("This file may contain credentials and requires one-time approval.")).toEqual([]);
    expect(getApprovalReasonNotes(undefined)).toEqual([]);
    expect(getApprovalReasonNotes("Allow Bash to run this command once?\nBash always-ask mode is enabled")).toEqual(["Bash always-ask mode is enabled"]);
  });

  it("keeps unknown reasons available behind an info icon", () => {
    render(<ApprovalReason reason="Bash always-ask mode is enabled" />);
    expect(screen.getByLabelText("审批原因")).toHaveAttribute("title", "Bash always-ask mode is enabled");
  });
});

describe("command prefix grant suggestion", () => {
  const suggestion = (selector: unknown) => ({
    suggestionId: "s1",
    lifetime: "session",
    action: "file.read",
    access: "read",
    selector,
    audience: { pluginId: "shell", permissionDomain: "process", policyVersion: 1 },
    label: "本会话内运行以 pnpm 开头的命令不再询问",
  }) as unknown as Parameters<typeof getCommandPrefixGrant>[0];

  it("reads the prefix tokens of a command_prefix selector", () => {
    expect(getCommandPrefixGrant(suggestion({ kind: "command_prefix", prefix: ["git", "status"] }))).toBe("git status");
  });

  it("ignores file selectors and malformed prefixes", () => {
    expect(getCommandPrefixGrant(suggestion({ kind: "exact", canonicalPath: "/tmp/a" }))).toBeNull();
    expect(getCommandPrefixGrant(suggestion({ kind: "command_prefix", prefix: [] }))).toBeNull();
    expect(getCommandPrefixGrant(suggestion({ kind: "command_prefix", prefix: ["pnpm", 1] }))).toBeNull();
  });
});

describe("submitApprovalDecision", () => {
  it("returns false when the bridge rejects or is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await submitApprovalDecision({ requestId: "r1", decision: "once" })).toBe(false);
    setupBridge({ "approvals.submit": vi.fn(async () => ({ ok: false, reason: "expired" })) });
    expect(await submitApprovalDecision({ requestId: "r1", decision: "deny" })).toBe(false);
    setupBridge({ "approvals.submit": vi.fn(async () => ({ ok: true })) });
    expect(await submitApprovalDecision({ requestId: "r1", decision: "once" })).toBe(true);
    warn.mockRestore();
  });
});

describe("useApprovalDecision follows the approval's own origin, not the selected target", () => {
  // 答复按待答自己的归属发：本机审批不带 hostId，远端审批带它所在的服务，借手审批属于本机。当前选中的运行目标不参与。
  const targets: Record<string, RunTarget> = {
    local: { kind: "local" },
    "owner remote": { kind: "remote", hostId: "h1", hostName: "Cloud" },
    "other remote": { kind: "remote", hostId: "h2", hostName: "Other" },
  };
  const approvals = {
    "local": { requestId: "local-r1", expectHost: undefined },
    "remote member": { requestId: "remote-approval:h1:r1", hostId: "h1", expectHost: "h1" },
    "borrowed hand": { requestId: "hand-r1", origin: { serverId: "h2", serverName: "Other", tool: "bash" }, expectHost: undefined },
  } as const;
  const wrapper = (target: RunTarget) => ({ children }: { children: ReactNode }) => (
    <RunTargetContext.Provider value={legacyRunTarget({ runTarget: target })}>{children}</RunTargetContext.Provider>
  );
  function bridge(options: { submit?: () => Promise<unknown>; listPending?: () => Promise<unknown>; h1?: "connected" | "offline"; h2?: "connected" | "offline" } = {}) {
    const submit = vi.fn(options.submit ?? (async () => ({ ok: true })));
    const listPending = vi.fn(options.listPending ?? (async () => Object.values(approvals).map(({ expectHost: _expect, ...entry }) => ({ toolName: "bash", summary: "", reason: "", createdAt: 1, expiresAt: 2, ...entry }))));
    setupBridge({
      "approvals.submit": submit,
      "approvals.listPending": listPending,
      "hosts.list": async () => [
        { id: "h1", hostId: "h1", name: "Cloud", state: options.h1 ?? "connected", endpoint: { kind: "wss", url: "wss://cloud" } },
        { id: "h2", hostId: "h2", name: "Other", state: options.h2 ?? "connected", endpoint: { kind: "wss", url: "wss://other" } },
      ],
      "events.hostsChanged": () => () => {}, "events.hostEvent": () => () => {},
    });
    return { submit, listPending };
  }

  describe.each(Object.entries(approvals))("%s approval", (_label, approval) => {
    it.each(Object.entries(targets))("submits to its own origin while the selected target is %s", async (_name, target) => {
      const { submit } = bridge();
      const { result } = renderHook(() => useApprovalDecision(approval.requestId), { wrapper: wrapper(target) });
      await waitFor(() => expect(result.current.disabled).toBe(false));
      await act(() => result.current.decide("once"));
      expect(submit).toHaveBeenCalledWith({ requestId: approval.requestId, ...(approval.expectHost ? { hostId: approval.expectHost } : {}), decision: "once" });
      expect(result.current.resolved).toBe("once");
      expect(result.current.error).toBeNull();
    });
  });

  it("disables the decision while the approval's own server is offline, whatever target is selected", async () => {
    const { submit } = bridge({ h1: "offline" });
    const { result } = renderHook(() => useApprovalDecision("remote-approval:h1:r1"), { wrapper: wrapper(targets["other remote"]) });
    await waitFor(() => expect(result.current.disabled).toBe(true));
    await act(() => result.current.decide("once"));
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps a local approval answerable while an unrelated selected server is offline", async () => {
    const { submit } = bridge({ h1: "offline" });
    const { result } = renderHook(() => useApprovalDecision("local-r1"), { wrapper: wrapper(targets["owner remote"]) });
    await act(async () => {});
    expect(result.current.disabled).toBe(false);
    await act(() => result.current.decide("deny"));
    expect(submit).toHaveBeenCalledWith({ requestId: "local-r1", decision: "deny" });
  });

  it("shows why a rejected answer did not go through and lets the user retry", async () => {
    let accept = false;
    const { submit } = bridge({ submit: async () => (accept ? { ok: true } : { ok: false, reason: "审批已失效或来源不符" }) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result } = renderHook(() => useApprovalDecision("remote-approval:h1:r1"), { wrapper: wrapper(targets.local) });
    await waitFor(() => expect(result.current.disabled).toBe(false));
    await act(() => result.current.decide("once"));
    expect(result.current.error).toBe("没能提交你的决定，请重试。");
    expect(result.current.resolved).toBeNull();
    expect(result.current.disabled).toBe(false);
    accept = true;
    await act(() => result.current.decide("once"));
    expect(submit).toHaveBeenCalledTimes(2);
    expect(result.current.resolved).toBe("once");
    expect(result.current.error).toBeNull();
    warn.mockRestore();
  });

  it("says so when the approval's origin cannot be read, and submits nothing", async () => {
    const { submit } = bridge({ listPending: async () => { throw new Error("offline"); } });
    const { result } = renderHook(() => useApprovalDecision("local-r1"), { wrapper: wrapper(targets.local) });
    await act(async () => {});
    await act(() => result.current.decide("once"));
    expect(submit).not.toHaveBeenCalled();
    expect(result.current.error).toBe("没能读到这个审批的来源，请稍后重试。");
    expect(result.current.disabled).toBe(false);
  });
});

describe("approval card error line", () => {
  const state = (error: string | null) => ({ submitting: null, resolved: null, disabled: false, error, serverName: null, serverTool: null, decide: vi.fn(async () => undefined) });
  it("shows the failure beside the buttons and nothing when there is none", () => {
    const { rerender } = render(<ApprovalActions state={state("没能提交你的决定，请重试。")} primaryLabel="允许" />);
    expect(screen.getByRole("alert")).toHaveTextContent("没能提交你的决定，请重试。");
    expect(screen.getByRole("button", { name: "允许" })).toBeEnabled();
    rerender(<ApprovalActions state={state(null)} primaryLabel="允许" />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("prefix suggestions follow the current approval request", () => {
  it("drops the previous prefix immediately and stays empty on a failed refresh", async () => {
    const grant = { suggestionId: "g1", action: "process.execute", access: "execute", lifetime: "session", selector: { kind: "command_prefix", prefix: ["pnpm"], cwdRoot: "/workspace" }, audience: { pluginId: "actspace.shell-tools", permissionDomain: "bash", policyVersion: 1 }, label: "pnpm" };
    const list = vi.fn().mockResolvedValueOnce([{ requestId: "r1", grantSuggestions: [grant] }]).mockRejectedValueOnce(new Error("offline"));
    setupBridge({ "approvals.listPending": list });
    const { result, rerender } = renderHook(({ id }) => useCommandPrefixGrantSuggestion(id), { initialProps: { id: "r1" } });
    await waitFor(() => expect(result.current?.suggestionId).toBe("g1"));
    rerender({ id: "r2" });
    expect(result.current).toBeUndefined();
    await act(async () => {});
    expect(result.current).toBeUndefined();
  });
});
