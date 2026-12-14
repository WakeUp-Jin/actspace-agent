import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("loads the desktop launcher via the installed admin export without bootstrapping a Host", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    const entry = import.meta.resolve("@actspace/agent-host/admin");
    const host = new URL(".", entry).href;
    registerHooks({ load(url, context, next) {
      if (url.startsWith(host) && !["admin.js", "storage.js", "windows-admin-directory.js"].includes(url.slice(host.length))) {
        throw new Error("Unexpected Host module in the desktop launcher: " + url);
      }
      return next(url, context);
    } });
    const api = await import("@actspace/agent-host/admin");
    console.log(JSON.stringify([api.acquireDesktopLauncher, api.readHostOwner, api.verifyHostOwner].map(fn => typeof fn)));
  `], { encoding: "utf8" });
  expect(JSON.parse(output)).toEqual(["function", "function", "function"]);
});
