import { expect, it } from "vitest";
import { validSessionHistoryResult, type HostSessionSnapshot } from "../host-protocol";

it("requires an exact history generation on every Host snapshot, including the initial observation", () => {
  const snapshot = { historyGeneration: 2 } satisfies Pick<HostSessionSnapshot, "historyGeneration">;
  const page = { snapshot };
  const initial = { snapshot: { observation: page } };
  expect(validSessionHistoryResult("sessions.observe", initial)).toBe(true);
  expect(validSessionHistoryResult("sessions.page", page)).toBe(true);
  expect(validSessionHistoryResult("sessions.observe", { snapshot: page })).toBe(false);
  for (const historyGeneration of [0, Number.MAX_SAFE_INTEGER, undefined, null, "1", -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const valid = historyGeneration === 0 || historyGeneration === Number.MAX_SAFE_INTEGER;
    const snapshot = { historyGeneration };
    for (const method of ["sessions.create", "sessions.fork", "sessions.update"] as const)
      expect(validSessionHistoryResult(method, snapshot)).toBe(valid);
    for (const method of ["sessions.page", "sessions.tool"] as const)
      expect(validSessionHistoryResult(method, { snapshot })).toBe(valid);
    expect(validSessionHistoryResult("sessions.observe", { snapshot: { observation: { snapshot } } })).toBe(valid);
    expect(validSessionHistoryResult("sessions.openSideChat", { session: { snapshot } })).toBe(valid);
  }
});
