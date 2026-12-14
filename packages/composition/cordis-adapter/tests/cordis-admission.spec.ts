import { posix, win32 } from "node:path";
import { expect, it } from "vitest";
import { familyRootFor, inspectCordisAdmission } from "../src/cordis-admission.js";

it("accepts the installed Cordis family", async () => {
  const report = await inspectCordisAdmission();
  expect(report.failures).toEqual([]);
  expect(report.singleFamily).toBe(true);
});

for (const path of [posix, win32]) {
  it("recognizes one hoisted release installation on " + path.sep, () => {
    const root = path.join("app", "node_modules");
    for (const name of ["cordis", "cordis-plugin-loader"]) {
      expect(familyRootFor(path.join(root, "@deepseek-ai", name, "package.json"), path.sep)).toBe(root);
    }
    expect(familyRootFor(path.join(root, "nested", "node_modules", "cordis", "package.json"), path.sep)).not.toBe(root);
  });
  for (const directory of ["vendor", ".pnpm"]) {
    it('groups packages by ' + path.sep + directory + ' without mixing different installations', () => {
      const base = path === win32 ? "D:\\My Project" : "/home/my project";
      const root = path.join(base, directory);
      const family = (dir: string, name: string) =>
        familyRootFor(path.join(dir, name, "node_modules", "@deepseek-ai", name, "package.json"), path.sep);
      expect(family(root, "cordis")).toBe(root);
      expect(family(root, "cordis-plugin-loader")).toBe(root);
      expect(family(path.join(base, "other", directory), "cordis")).not.toBe(root);
    });
  }
}
