import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("独立 Node 进程可加载插件并启动真实包内 Worker，不需要 Electron", async () => {
  const root = await mkdtemp(join(tmpdir(), "stats-node-host-"));
  try {
    const script = `
      import { apply } from ${JSON.stringify(new URL("../../dist/plugin.js", import.meta.url).href)};
      const effects = [];
      const services = new Map([
        ['actspace.host.session', { dataRoot: process.env.STATS_TEST_ROOT }],
        ['session.runtime', { querySources: async () => ({sources: [], failedSessionIds: []}), globalSessionSummaries: async () => [] }],
      ]);
      apply({get: id => services.get(id), provide: (id, value) => services.set(id, value), effect: fn => effects.push(fn())});
      const stats = services.get('stats.read-model');
      try {
        const activity = await stats.getActivity({scope: 'global', range: 'total'});
        const harness = await stats.queryHarnessStats({requestId: 'r', kind: 'overview', filter: {range: 'total', sessionKind: 'all'}});
        console.log(JSON.stringify({requests: activity.summary.requestCount, kind: harness.data.kind}));
      } finally { for (const dispose of effects) await dispose(); }
    `;
    const entry = join(root, "host.mjs");
    await writeFile(entry, script);
    const { stdout } = await promisify(execFile)(process.execPath, [entry], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)), env: { ...process.env, STATS_TEST_ROOT: root }, timeout: 30_000,
    });
    expect(JSON.parse(stdout.trim())).toEqual({ requests: 0, kind: "overview" });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 40_000);
