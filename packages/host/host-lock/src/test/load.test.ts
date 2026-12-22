import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("loads four files besides shared contracts: no session journal, no storage, no Host", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    const loaded = [];
    registerHooks({ load(url, context, next) {
      if (url.startsWith("file:")) loaded.push(url);
      return next(url, context);
    } });
    const api = await import("@actspace/host-lock");
    console.log(JSON.stringify({ loaded, api: [api.acquireDesktopLauncher, api.readHostOwner, api.verifyHostOwner].map(fn => typeof fn) }));
  `], { encoding: "utf8" });
  const { loaded, api } = JSON.parse(output) as { loaded: string[]; api: string[] };
  expect(api).toEqual(["function", "function", "function"]);
  const packages = fileURLToPath(new URL("../../../../", import.meta.url));
  const files = loaded.map(url => relative(packages, fileURLToPath(url)).replaceAll("\\", "/"));
  expect(files.filter(file => !file.startsWith("util/shared/dist/")).sort()).toEqual([
    "host/host-lock/dist/index.js",
    "session/session-journal/dist/errors.js",
    "session/session-persistence-jsonl/dist/process-start.js",
    "session/session-persistence-jsonl/dist/writer-lease.js",
  ]);
});
