// npm scripts use cmd.exe on Windows. Set telemetry before loading the local Astro CLI.
process.env.ASTRO_TELEMETRY_DISABLED = "1";
await import(new URL("./bin/astro.mjs", import.meta.resolve("astro/package.json")).href);
