import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPermissionRecovery } from "../computer-use-recovery";

let desktopRoot: string;
beforeEach(async () => { desktopRoot = await mkdtemp(join(tmpdir(), "actspace-recovery-")); });
afterEach(async () => { await rm(desktopRoot, { recursive: true, force: true }); });
const both = { accessibility: true, screenRecording: true };
const none = { accessibility: false, screenRecording: false };
const signature = (hash = "a") => ["Identifier=com.actspace.desktop", "Signature=adhoc", "CDHash=" + hash.repeat(40)].join("\n");
function fixture(output = signature(), platform: NodeJS.Platform = "darwin") {
  const run = vi.fn(async (file: string, _args: string[]) => file === "/usr/bin/codesign" ? output : "");
  const check = vi.fn(async () => none);
  const service = createPermissionRecovery({ desktopRoot, platform, executable: "/Applications/Actspace.app/Contents/MacOS/ActSpace", run, check });
  return { service, check, run };
}

it("distinguishes missing grants from an update and never treats a stored signature as permission", async () => {
  const { service, run } = fixture();
  expect(await service.describe(none)).toEqual({ ...none, recovery: "adhoc" });
  expect(await service.describe(both)).toEqual(both);
  expect(await fixture().service.describe(none)).toEqual({ ...none, recovery: "adhoc" });
  const updated = fixture(signature("b"));
  expect(await updated.service.describe(none)).toEqual({ ...none, recovery: "changed" });
  expect(await updated.service.describe({ ...none, accessibility: true })).toMatchObject({ recovery: "changed" });
  expect(await updated.service.describe(both)).toEqual(both);
  expect(await fixture(signature("b")).service.describe(none)).toMatchObject({ recovery: "adhoc" });
  expect(run.mock.calls.every(([file]) => file === "/usr/bin/codesign")).toBe(true);
});

it.each([signature().replace("adhoc", "Developer ID"), signature().replace("com.actspace.desktop", "com.actspace.dev"), ""])(
  "preserves signed, unrelated and unknown identities (%#)", async output => {
    const { service, run } = fixture(output);
    expect(await service.describe(none)).toEqual(none);
    await expect(service.reset("both")).rejects.toThrow();
    expect(run.mock.calls.every(([file]) => file === "/usr/bin/codesign")).toBe(true);
  });

it("does not run macOS utilities on other platforms", async () => {
  const { service, run } = fixture(signature(), "win32");
  expect(await service.describe(none)).toEqual(none);
  await expect(service.reset("both")).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

it("checks again after confirmation, skips restored access and targets only this app", async () => {
  const { service, run, check } = fixture();
  check.mockResolvedValue({ ...none, accessibility: true });
  expect(await service.reset("both")).toEqual({ reset: ["screenRecording"], failed: [] });
  expect(run.mock.calls.filter(([file]) => file === "/usr/bin/tccutil")).toEqual([
    ["/usr/bin/tccutil", ["reset", "ScreenCapture", "com.actspace.desktop"]],
  ]);
});

it("never widens a single reset, and reports partial failure without leaking command errors", async () => {
  const { service, run } = fixture();
  await service.reset("accessibility");
  expect(run.mock.calls.filter(([file]) => file === "/usr/bin/tccutil")).toEqual([
    ["/usr/bin/tccutil", ["reset", "PostEvent", "com.actspace.desktop"]],
  ]);
  run.mockImplementation(async (file, args) => {
    if (file === "/usr/bin/codesign") return signature();
    if (args[1] === "PostEvent") throw new Error("private path");
    return "";
  });
  expect(await service.reset("both")).toEqual({ reset: ["screenRecording"], failed: ["accessibility"] });
});

it("refuses to reset if the installation changes again while the page is open", async () => {
  const { service, run } = fixture();
  await service.describe(none);
  run.mockResolvedValueOnce(signature("b"));
  await expect(service.reset("both")).rejects.toThrow();
  expect(run.mock.calls.every(([file]) => file === "/usr/bin/codesign")).toBe(true);
});

it("never resets on a failed probe, and rejects concurrent attempts", async () => {
  const { service, check, run } = fixture();
  const pending = Promise.withResolvers<typeof none>();
  check.mockReturnValueOnce(pending.promise);
  const first = service.reset("screenRecording");
  await expect(service.reset("both")).rejects.toThrow();
  await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
  pending.reject(new Error("probe failed"));
  expect(await first).toEqual({ reset: [], failed: ["screenRecording"] });
  expect(run.mock.calls.every(([file]) => file === "/usr/bin/codesign")).toBe(true);
});
