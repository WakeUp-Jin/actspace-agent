import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSessionAttachment, sanitizeAttachmentName } from "../session-attachment-service";
import { DesktopRpc } from "../service";

vi.mock("electron", () => ({ shell: { showItemInFolder: vi.fn(), openPath: vi.fn() } }));

let root: string;
let original: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "actspace-attachment-test-"));
  original = join(root, "artifact-1");
  await writeFile(original, "a,b\n1,2\n", { mode: 0o755 });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function rpc(name: string, calls: unknown[] = []) {
  return new DesktopRpc({ async call(method: string, params: unknown) {
    calls.push([method, params]);
    if (method === "artifacts.describe") return { id: "artifact-1", mediaType: "text/csv", size: 8, sha256: "x", name };
    if (method === "artifacts.resolvePath") return { path: original };
    throw new Error(`unexpected ${method}`);
  } } as never);
}

describe("sanitizeAttachmentName", () => {
  it.each([
    ["usage-events-2026-12-24.csv", "usage-events-2026-12-24.csv"],
    ["中文 报表.xlsx", "中文 报表.xlsx"],
    ["../../etc/passwd", "passwd"],
    ["..\\..\\evil.exe", "evil.exe"],
    ["/abs/path.txt", "path.txt"],
    ["..", "attachment"],
    ["", "attachment"],
    [".hidden", "hidden"],
    ["a:b\u0000c?.txt", "a_b_c_.txt"],
  ])("%j -> %j", (input, expected) => {
    expect(sanitizeAttachmentName(input)).toBe(expected);
  });

  it("truncates long names by bytes and keeps the extension", () => {
    const result = sanitizeAttachmentName(`${"长".repeat(200)}.csv`);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(200);
    expect(result.endsWith(".csv")).toBe(true);
  });
});

describe("openSessionAttachment", () => {
  it("opens a copy carrying the original name; editing the copy leaves the artifact untouched", async () => {
    const opened: string[] = [];
    const openPath = async (path: string) => { opened.push(path); await writeFile(path, "changed"); return ""; };
    const calls: unknown[] = [];
    const input = { sessionId: "s", artifactId: "artifact-1", action: "open" as const };
    expect(await openSessionAttachment(input, rpc("../report.command", calls), { tempRoot: root, openPath })).toEqual({ ok: true });
    expect(await openSessionAttachment(input, rpc("report.csv"), { tempRoot: root, openPath })).toEqual({ ok: true });
    expect(opened.map((path) => basename(path))).toEqual(["report.command", "report.csv"]);
    expect(dirname(dirname(opened[0]!))).toBe(root);
    expect(dirname(opened[0]!)).not.toBe(dirname(opened[1]!));
    expect(await readFile(original, "utf8")).toBe("a,b\n1,2\n");
    if (process.platform !== "win32") expect((await stat(opened[0]!)).mode & 0o777).toBe(0o600);
    expect(calls).toContainEqual(["artifacts.resolvePath", { sessionId: "s", artifactId: "artifact-1" }]);
  });

  it("passes no_application through and reveals the copy, not the artifact", async () => {
    const showItemInFolder = vi.fn();
    const deps = { tempRoot: root, showItemInFolder, openPath: async () => "Failed to open path" };
    expect(await openSessionAttachment({ sessionId: "s", artifactId: "artifact-1", action: "open" }, rpc("a.xyz"), deps)).toMatchObject({ ok: false, error: "no_application" });
    expect(await openSessionAttachment({ sessionId: "s", artifactId: "artifact-1", action: "reveal" }, rpc("a.xyz"), deps)).toEqual({ ok: true });
    expect(showItemInFolder).toHaveBeenCalledWith(expect.stringMatching(/a\.xyz$/));
    expect(showItemInFolder).not.toHaveBeenCalledWith(original);
  });

  it("refuses remote sessions and missing artifacts without opening anything", async () => {
    const openPath = vi.fn(async () => "");
    const { encodeSessionLocator } = await import("@actspace/shared/session-locator");
    const calls: unknown[] = [];
    const remote = encodeSessionLocator({ hostId: "h", sessionId: "s" });
    expect(await openSessionAttachment({ sessionId: remote, artifactId: "artifact-1", action: "open" }, rpc("a.csv", calls), { tempRoot: root, openPath })).toMatchObject({ error: "invalid_target" });
    expect(calls).toEqual([]);
    original = join(root, "gone");
    expect(await openSessionAttachment({ sessionId: "s", artifactId: "artifact-1", action: "open" }, rpc("a.csv"), { tempRoot: root, openPath })).toMatchObject({ error: "invalid_target" });
    expect(openPath).not.toHaveBeenCalled();
  });
});
