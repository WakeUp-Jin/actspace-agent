import { expect, it } from "vitest";
import { join } from "node:path";
import { computerUseHelperPath } from "../runtime-v2/host";

it("uses only the pinned helper in Desktop development or the deployed service", () => {
  const root = join(process.cwd(), "root");
  const resource = join("computer-use", "ActSpaceComputerUse");
  const dev = join(root, "apps", "cli", "dist", "runtime-v2");
  expect(computerUseHelperPath(dev, "darwin")).toBe(join(root, "dist", resource));
  expect(computerUseHelperPath(join(root, "app", "service", "dist", "runtime-v2"), "darwin")).toBe(join(root, "app", resource));
  expect(computerUseHelperPath(dev, "linux")).toBeUndefined();
  expect(computerUseHelperPath(dev, "win32")).toBeUndefined();
});
