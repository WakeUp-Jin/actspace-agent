import assert from "node:assert/strict";

const windowControl = ["computerUse.getState", "computerUse.select", "computerUse.pause", "computerUse.resume", "computerUse.stop"];

/** Standalone Hosts and Desktop Hosts with the plugin off omit exactly these control RPCs. */
export function assertCapabilitiesWithoutComputerUse(capabilities, methods) {
  for (const name of windowControl) {
    assert.ok(methods.includes(name), `Missing protocol method: ${name}`);
    assert.equal(Object.hasOwn(capabilities, name), false, `Unexpected control method: ${name}`);
  }
  const expected = methods.filter(name => !windowControl.includes(name));
  assert.deepEqual(Object.keys(capabilities).sort(), expected.sort());
}
