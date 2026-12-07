// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { SettingsService } from "../settings-service";
import { homePath } from "@actspace/shared";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const crypto = { isAvailable: async () => true, encrypt: async (plain: string) => Buffer.from(plain), decrypt: async (cipher: Buffer) => cipher.toString() };

it("ignores the old per-plugin settings of the external subagent plugins left in an existing settings.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-ext-subagent-")); roots.push(root);
  const settings = new SettingsService({ dataRoot: root, crypto }); await settings.load();
  await settings.updateNamespaceV4({ namespace: "tools", expectedRevision: settings.getV4().revision, patch: { plugins: { "subagent-codex": false } } });
  const file = homePath(root, "settings");
  const stored = JSON.parse(await readFile(file, "utf8"));
  stored.tools.externalSubagents = { codex: { approvalPolicy: "untrusted", sandbox: "read-only" }, claudeCode: { permissionMode: "plan" } };
  await writeFile(file, JSON.stringify(stored));
  const reloaded = new SettingsService({ dataRoot: root, crypto }); await reloaded.load();
  const tools = reloaded.getV4().settings.tools as unknown as Record<string, unknown>;
  expect(tools.externalSubagents).toBeUndefined();
  expect(tools.plugins).toEqual({ "subagent-codex": false });
  // 之后再改别的设置，旧字段也不会被写回去。
  await reloaded.updateNamespaceV4({ namespace: "tools", expectedRevision: reloaded.getV4().revision, patch: { showFileChangeStats: false } });
  expect(JSON.stringify(JSON.parse(await readFile(file, "utf8")))).not.toContain("externalSubagents");
});
