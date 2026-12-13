import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { runtimeInstallation } from "./plugin-paths.js";
import { SHARED_MODULES } from "./shared-modules.generated.js";

it("resolves every shared file as an ESM import, including dependencies local to a plugin", () => {
  // The flag enables Node's two-argument resolve only in this independent reference process.
  const reference = execFileSync(process.execPath, ["--experimental-import-meta-resolve", "--input-type=module", "-e", `
    const urls = ${JSON.stringify(SHARED_MODULES)}.map(({ specifier, from }) => {
      try { return import.meta.resolve(specifier); }
      catch { return import.meta.resolve(specifier, import.meta.resolve(from + "/manifest")); }
    });
    console.log(JSON.stringify(urls));
  `], { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const expected: string[] = JSON.parse(reference);
  const { resolveModule } = runtimeInstallation();
  SHARED_MODULES.forEach(({ specifier, from }, index) => {
    expect(pathToFileURL(resolveModule(specifier, from)).href, specifier).toBe(expected[index]);
  });
});

it("supports the HostClient named import in copies and the desktop require entry", () => {
  const specifier = "@actspace/client/host";
  const path = runtimeInstallation().resolveModule(specifier, "@actspace/connections");
  const require = createRequire(import.meta.resolve("@actspace/connections/manifest"));
  expect(require(specifier).HostClient).toBeTypeOf("function");
  // Use the native loader here. Vitest's CJS interop can synthesize a missing named export.
  const script = `import { HostClient } from ${JSON.stringify(pathToFileURL(path).href)}; console.log(typeof HostClient);`;
  expect(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }).trim()).toBe("function");
});
