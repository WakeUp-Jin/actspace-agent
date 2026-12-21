import assert from "node:assert/strict";

const windowControl = [
  "computerUse.getState", "computerUse.select", "computerUse.pause", "computerUse.resume", "computerUse.stop",
  "computerUse.applicationRequest", "computerUse.decideApplication",
];
const setup = ["computerUse.permissions", "computerUse.resetApplications"];

/** Only a Mac Desktop Host can offer setup before the plugin is loaded. */
export function assertCapabilitiesWithoutComputerUse(capabilities, methods, { desktop = false } = {}) {
  const omitted = desktop && process.platform === "darwin" ? windowControl : [...windowControl, ...setup];
  for (const name of omitted) {
    assert.ok(methods.includes(name), `Missing protocol method: ${name}`);
    assert.equal(Object.hasOwn(capabilities, name), false, `Unexpected control method: ${name}`);
  }
  const expected = methods.filter(name => !omitted.includes(name));
  assert.deepEqual(Object.keys(capabilities).sort(), expected.sort());
}
