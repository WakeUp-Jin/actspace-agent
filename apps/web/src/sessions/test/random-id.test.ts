import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { randomId } from "../random-id";

it("makes distinct UUID v4 strings", () => {
  const ids = new Set(Array.from({ length: 50 }, () => randomId()));
  expect(ids.size).toBe(50);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

// http 打开的网页没有 crypto.randomUUID（只在安全上下文提供），一用就在手机上发送失败。
it("never calls crypto.randomUUID in the web app", () => {
  const root = resolve(__dirname, "../..");
  const files: string[] = [];
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) { if (name !== "test") walk(path); } else if (/\.tsx?$/.test(name)) files.push(path); } };
  walk(root);
  expect(files.filter(file => readFileSync(file, "utf8").includes("randomUUID("))).toEqual([]);
});
