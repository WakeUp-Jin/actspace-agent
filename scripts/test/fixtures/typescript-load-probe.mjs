// Preloaded into one process with `node --import`: appends the URL of every file of the TypeScript compiler the
// process loads to the file named by ACTSPACE_TEST_TYPESCRIPT_LOADS. Until the first one is loaded there is no file.
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, nextLoad) {
    if (url.includes("/node_modules/typescript/")) appendFileSync(process.env.ACTSPACE_TEST_TYPESCRIPT_LOADS, `${url}\n`);
    return nextLoad(url, context);
  },
});
