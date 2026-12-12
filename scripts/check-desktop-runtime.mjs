// Base CI runs without pnpm install. Check ownership in source, then resolve the
// actual emitted requests inside the pruned production tree during packaging.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin, stripTypeScriptTypes } from "node:module";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

function sourceJS(text) {
  // Node would turn a list of only inline type specifiers into a side-effect
  // import. Desktop's tsc drops it. Mixed imports still need their module.
  const source = text.replace(/\b(?:import|export)\s*\{([^{}]*)\}\s*from\s*["'][^"'\n]+["']/g, (statement, names) => {
    const parts = names.split(",").map(name => name.trim()).filter(Boolean);
    return parts.length && parts.every(name => /^type\s+(?!as\b)/.test(name)) ? "" : statement;
  });
  return stripTypeScriptTypes(source, { mode: "transform" });
}

function* requests(js) {
  // TypeScript transform prints one line per declaration, including re-exports.
  const refs = /(?:^\s*(?:import|export)\s+(?:[^"'\n;]*?\s+from\s+)?|(?<![\w$.])(?:import|require)\s*\(\s*)["'`]([^"'`\n]+)["'`]/gm;
  for (const [, id] of js.matchAll(refs)) yield id;
}

export function checkDesktopRuntime(desktop, deployment) {
  const manifest = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
  const root = realpathSync(deployment ?? desktop);
  const failures = [];
  for (const area of ["main", "preload"]) {
    const dir = join(root, deployment ? "dist-electron" : "src", area);
    const files = readdirSync(dir, { recursive: true, withFileTypes: true });
    for (const entry of files) {
      if (!entry.isFile() || !/\.[cm]?[jt]s$/.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      const label = relative(root, file);
      if (label.split(sep).some(part => ["test", "tests", "__tests__"].includes(part)) || /\.(test|spec|d)\.[cm]?[jt]s$/.test(label)) continue;
      const text = readFileSync(file, "utf8");
      for (const id of requests(deployment ? text : sourceJS(text))) {
        if (isBuiltin(id) || id === "electron") continue;
        const name = id.split("/").slice(0, id.startsWith("@") ? 2 : 1).join("/");
        if (!id.startsWith(".") && !Object.hasOwn(manifest.dependencies ?? {}, name)) {
          const reason = Object.hasOwn(manifest.devDependencies ?? {}, name) ? "devDependencies only" : "undeclared";
          failures.push(`${label}: ${id} (${reason} in desktop package.json)`);
        } else if (deployment) {
          try {
            const target = realpathSync(createRequire(file).resolve(id));
            if (!target.startsWith(root + sep)) failures.push(`${label}: ${id} resolves outside deployment`);
          } catch (error) {
            failures.push(`${label}: ${id} (${error.code})`);
          }
        }
      }
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  checkDesktopRuntime(fileURLToPath(new URL("../apps/desktop", import.meta.url)), process.argv[2]);
  console.log("Desktop main and preload runtime dependencies verified");
}
