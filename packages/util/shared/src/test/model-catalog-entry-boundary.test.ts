import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

/**
 * 生成的模型目录打进包里有两百多 kB，只给 Host 和费用计算用，走独立入口 `./model-catalog-data`。
 * 桌面渲染端和 Web 打包时直接读 src：别的公开入口只要把它带进模块图，首屏包就跟着变大，
 * 而且 tree-shaking 去不掉（引用它的模块有顶层计算）。
 */
const CATALOG_ENTRY = "./model-catalog-data";
const CATALOG_MODULE = "../generated/model-catalog.generated";

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  exports: Record<string, { default: string }>;
};
const sourceOf = (target: string) => target.replace(/^\.\/dist\//, "../").replace(/\.js$/, "");
const otherEntries = Object.entries(manifest.exports)
  .filter(([name]) => name !== CATALOG_ENTRY)
  .map(([name, target]) => [name, sourceOf(target.default)] as const);

/** 每次都重新登记替身：`vi.mock` 的工厂结果会跨 `resetModules` 缓存，只有第一次加载能被看见。 */
async function loadsCatalog(source: string): Promise<boolean> {
  let loaded = false;
  vi.resetModules();
  vi.doMock(CATALOG_MODULE, () => {
    loaded = true;
    return { BUILTIN_MODEL_CATALOG: { schemaVersion: 1, generatedAt: "", contentHash: "", entries: [] } };
  });
  await import(source);
  return loaded;
}

it("能发现目录被加载，前一次检查不影响后一次", async () => {
  expect(sourceOf(manifest.exports[CATALOG_ENTRY].default)).toBe(CATALOG_MODULE);
  expect(await loadsCatalog("../custom-model-reasoning")).toBe(true);
  expect(await loadsCatalog("../model-config")).toBe(false);
  expect(await loadsCatalog("../custom-model-reasoning")).toBe(true);
});

it.each(otherEntries)("入口 %s 不加载生成的模型目录", async (_name, source) => {
  expect(await loadsCatalog(source)).toBe(false);
});
