import { build } from "esbuild";
await build({ entryPoints: ["src/cli.ts"], outfile: "bin/actspace.mjs", bundle: true, platform: "node", target: "node22", format: "esm" });
