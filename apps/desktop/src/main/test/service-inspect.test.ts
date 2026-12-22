import { expect, it } from "vitest";
import { serviceInspectPort } from "../service";

it("opens the local service's inspector on the port the development launcher names", () => {
  expect(serviceInspectPort("9231", false)).toBe(9231);
  expect(serviceInspectPort("65535", false)).toBe(65535);
});

it("never opens the local service's inspector in a packaged app", () => {
  expect(serviceInspectPort("9231", true)).toBeUndefined();
});

it("opens no inspector when the value is missing or is not a port", () => {
  for (const value of [undefined, "", "0", "65536", "123456", "-1", "9231x", "0x2407", "92.31", " 9231", "auto"]) {
    expect(serviceInspectPort(value, false), String(value)).toBeUndefined();
  }
});
