import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// 会话的三个包是 Host 插件。Host 换成副本后，Harness 这边直接导入的仍是内置那一份（T1.14）。
// 所以 Harness 只能从它们值导入没有模块级状态的函数和常量（scripts/check-plugin-identity.mjs 的 SESSION_VALUE_IMPORTS）。
// 这里把每个包各打包两份，模拟"原件"和"副本"，逐个确认：两份各调用一次，结果相同；一份写下的状态，另一份读得到。

type Journal = typeof import("@actspace/session-journal");
type Persistence = typeof import("@actspace/session-persistence");
type Projection = typeof import("@actspace/session-projection");
type Copies = { journal: Journal; persistence: Persistence; projection: Projection };

let root: string;
let original: Copies;
let copy: Copies;

async function bundle(dir: string, specifier: string, name: string): Promise<unknown> {
  const outfile = join(dir, `${name}.mjs`);
  await build({ entryPoints: [specifier], absWorkingDir: process.cwd(), bundle: true, format: "esm", platform: "node", target: "node22", outfile, logLevel: "silent" });
  return import(pathToFileURL(outfile).href);
}

async function load(dir: string): Promise<Copies> {
  return {
    journal: await bundle(dir, "@actspace/session-journal", "journal") as Journal,
    persistence: await bundle(dir, "@actspace/session-persistence", "persistence") as Persistence,
    projection: await bundle(dir, "@actspace/session-projection", "projection") as Projection,
  };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "actspace-session-copies-"));
  original = await load(join(root, "original"));
  copy = await load(join(root, "copy"));
}, 60_000);
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

const source = { ownerPluginId: "@actspace/core" } as const;
const candidate = (type: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type, eventVersion: 1, source, data, surface: null, ...extra }) as never;

function journalWith(copies: Copies) {
  const journal = new copies.journal.SessionJournal({ registry: copies.journal.createCoreCodecRegistry(), now: () => "2026-11-29T12:00:00.000Z" });
  journal.append(candidate("session/workspace-set", { workspaceRoot: "/work/space" }));
  journal.append(candidate("user/message", { messageId: "user-1", content: "one" }, { surface: { kind: "append" } }));
  journal.append(candidate("assistant/message", { messageId: "assistant-1", content: "two" }, { surface: { kind: "append" } }));
  journal.append(candidate("permission/mode-set", { mode: "full-access" }));
  return journal;
}

describe("session functions the Harness imports directly are copy-safe", () => {
  it("the two bundles are separate module instances", () => {
    expect(copy.journal.SessionJournal).not.toBe(original.journal.SessionJournal);
  });

  it("resolveSessionWorkspaceRoot reads the same projection from either copy", () => {
    const journal = journalWith(original);
    const header = { cwd: "/fallback" } as never;
    expect(original.journal.resolveSessionWorkspaceRoot(header, journal)).toBe("/work/space");
    expect(copy.journal.resolveSessionWorkspaceRoot(header, journal)).toBe("/work/space");
    expect(copy.journal.resolveSessionWorkspaceRoot(header, journal.events)).toBe("/work/space");
  });

  it("isTrustedSurfaceView and surfaceViewVersion agree across copies", () => {
    const fromOriginal = journalWith(original).surface;
    const fromCopy = journalWith(copy).surface;
    expect(copy.journal.isTrustedSurfaceView(fromOriginal)).toBe(true);
    expect(original.journal.isTrustedSurfaceView(fromCopy)).toBe(true);
    expect(copy.journal.surfaceViewVersion(fromOriginal)).toBe(original.journal.surfaceViewVersion(fromOriginal));
    expect(original.journal.surfaceViewVersion(fromCopy)).toBe("0:2:2");
  });

  it("createCompactionTransaction builds the same events in either copy", () => {
    const surface = journalWith(original).surface;
    const options = { surface, start: 0, end: 2, summary: { kind: "message", role: "user", messageId: "summary-1", content: "s" } as never, compactionId: "c-1", contributorIds: ["test"], summaryDigest: "d", replacedTokens: { conversation: 10, summarizedConversation: 0 }, estimatorVersion: "v1" };
    expect(copy.journal.createCompactionTransaction(options)).toEqual(original.journal.createCompactionTransaction(options));
  });

  it("validateSessionEvents gives the same result in either copy", () => {
    const events = journalWith(original).events;
    expect(copy.journal.validateSessionEvents(events, copy.journal.createCoreCodecRegistry())).toEqual(original.journal.validateSessionEvents(events, original.journal.createCoreCodecRegistry()));
  });

  it("FORKED_SUBAGENT_PRESET_ID is the same constant", () => {
    expect(copy.journal.FORKED_SUBAGENT_PRESET_ID).toBe(original.journal.FORKED_SUBAGENT_PRESET_ID);
  });

  it("settleOpenTurnWork plans the same recovery in either copy", async () => {
    const journal = new original.journal.SessionJournal({ registry: original.journal.createCoreCodecRegistry(), now: () => "2026-11-29T12:00:00.000Z" });
    journal.append(candidate("turn/start", { turnId: "turn-1" }));
    const appended: unknown[][] = [];
    const session = { journal, appendMany: async (items: unknown[]) => { appended.push(items); return []; } } as never;
    const fromOriginal = await original.persistence.settleOpenTurnWork(session, 0);
    const fromCopy = await copy.persistence.settleOpenTurnWork(session, 0);
    expect(fromCopy).toEqual(fromOriginal);
    expect(appended[1]).toEqual(appended[0]);
  });

  it("projectPermissionMode and applySessionGrantEvent give the same results in either copy", () => {
    const events = journalWith(original).events;
    expect(original.projection.projectPermissionMode(events)).toBe("full-access");
    expect(copy.projection.projectPermissionMode(events)).toBe("full-access");
    const grant = { seq: 9, type: "permission/grant-revoked", data: { grantId: "g-1", revokedAt: "2026-11-29T12:00:00.000Z" } } as never;
    const state = [{ grantId: "g-1", grant: null, revokedAt: null }];
    expect(copy.projection.applySessionGrantEvent(state, grant)).toEqual(original.projection.applySessionGrantEvent(state, grant));
  });
});
