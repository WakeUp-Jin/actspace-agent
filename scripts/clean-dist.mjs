import { rm } from "node:fs/promises";

const options = { recursive: true, force: true, maxRetries: 3 };
await rm("dist", options);
if (process.argv.includes("--electron")) await rm("dist-electron", options);
