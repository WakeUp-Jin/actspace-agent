import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCordisRoot, publishPluginArtifact, pluginId, entryId, serviceId } from '../../../packages/composition/cordis-adapter/dist/index.js';
import { composeRuntime } from '../../../packages/composition/composition/dist/index.js';
import { HarnessControl } from '../../../packages/harness-evolution/harness-control/dist/index.js';
import { readApprovedState, writeApprovedState } from '../../../packages/composition/boot/dist/index.js';
const [directory, phase] = process.argv.slice(2);
const root = await createCordisRoot();
const artifactRoot = join(directory, 'artifacts');
async function publish(id) {
  const sourceRoot = join(directory, id); await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, 'plugin.js'), `export function apply(ctx) { ctx.provide('reader', { read: () => '${id}' }); }`);
  return publishPluginArtifact({ sourceRoot, artifactRoot, files: ['plugin.js'], plugin: {
    schemaVersion: 1, pluginId: pluginId(id), version: '1', name: id, runtimeContract: 'actspace.runtime.v2', source: { kind: 'builtin', reference: id }, codecs: [],
    behaviors: [{ entryId: entryId(id), module: './plugin.js', required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null, provides: [serviceId('reader')], injects: [], contracts: { services: { provides: [{ id: 'reader', version: 1 }], requires: [] }, events: { provides: [], requires: [] } } }], contributions: { services: ['reader'], events: [], contributions: [] },
  } });
}
const old = await publish('old'); const next = await publish('new');
const composition = composeRuntime({ profile: { id: 'main', runtimeContract: 'actspace.runtime.v2', orderedBundleIds: ['base'] }, bundles: [{ id: 'base', version: '1', provenance: 'test', manifests: [old.manifest.plugin] }], hostCapabilities: [] });
const stop = async () => {
  // Keep the process alive until the parent injects SIGKILL; the lease heartbeat is unref'd.
  setInterval(() => {}, 1000);
  process.send?.({ phase }); await new Promise(() => {});
};
const { approved } = await readApprovedState(directory);
const control = new HarnessControl({ context: root.context, dataRoot: directory, artifactRoot, runtimeId: `process-${process.pid}`, sharedServices: [], compatibility: { services: [], events: [], sharedModules: [], codecArtifacts: [] }, builtin: async () => ({ composition, artifacts: new Map([['old', old]]), sharedServices: [] }), launch: approved ? { level: 'approved', selection: approved } : { level: 'builtin' } });
async function applyApproved(selection) {
  const result = await control.applyInPlace(selection, { edit: 'recovery' });
  if (!result.ok) throw new Error(`Apply failed: ${JSON.stringify(result.failure)}`);
  // Version history is already recorded; approved.json is the restart selection commit point.
  if (phase === 'before-persist') await stop();
  await writeApprovedState(directory, { ...(await readApprovedState(directory)), approved: selection });
  if (phase === 'after-persist') await stop();
  return result;
}
try {
  await control.initialize();
  if (phase === 'lock-check') {
    process.send?.({ locked: control.inspect().blocked.includes('owned by another Host') });
  } else if (phase === 'inspect') {
    const lease = await control.acquire('main');
    process.send?.({ revision: lease.revision, value: lease.getService('reader').read(), blocked: control.inspect().blocked });
    await lease.release();
  } else {
    const result = await applyApproved({ commit: 'recovery', hostDigest: 'fixture', bundles: { new: next.artifactId }, hostEntries: [], harnessPatch: { id: 'recovery', provenance: 'test', operations: [{ id: 'new#1', kind: 'replace', target: 'old', artifactId: next.artifactId, manifestEntryId: 'new' }] } });
    if (result.record.revision !== 2) throw new Error(`Unexpected applied revision: ${result.record.revision}`);
    if (phase === 'after-ack') await stop();
  }
} catch (error) { process.send?.({ error: String(error), cause: String(error.cause) }); process.exitCode = 1; }
finally { await control.close(); await root.dispose(); process.disconnect?.(); }
