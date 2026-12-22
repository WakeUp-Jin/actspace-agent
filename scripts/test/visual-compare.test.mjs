import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compareImages } from "../../apps/desktop/scripts/visual-compare.mjs";

// pngjs 是 desktop 的开发依赖，从那边解析。
const { PNG } = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))("pngjs");

/** 一张纯色的图，paint 里再改个别像素：`{ "x,y": [r, g, b] }`。 */
function image(width, height, [r, g, b], paint = {}) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = paint[`${x},${y}`] ?? [r, g, b];
      png.data.set([red, green, blue, 255], (y * width + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

const grey = [222, 222, 217];

test("一样的图：没有差别", () => {
  assert.equal(compareImages(image(8, 8, grey), image(8, 8, grey)), null);
});

test("一个像素的一个通道差一级也算不一样", () => {
  const result = compareImages(image(8, 8, grey), image(8, 8, grey, { "3,4": [222, 223, 217] }));
  assert.equal(result.reason, "1 个像素不一样（占 1.56%），颜色最多差 1 级（满 255）");
  assert.ok(Buffer.isBuffer(result.diff));
});

test("整块颜色偏一点：每个像素都算，不因为看不出来就放过", () => {
  // 边框色 #deded9 → #e4e4e0 这种改动，每个通道只差六七级。
  const result = compareImages(image(10, 10, grey), image(10, 10, [228, 228, 224]));
  assert.equal(result.reason, "100 个像素不一样（占 100.00%），颜色最多差 7 级（满 255）");
});

test("差异图和原图一样大，变了的像素标成红色", () => {
  const { diff } = compareImages(image(6, 4, [255, 255, 255]), image(6, 4, [255, 255, 255], { "2,1": [0, 0, 0] }));
  const png = PNG.sync.read(diff);
  assert.deepEqual([png.width, png.height], [6, 4]);
  assert.deepEqual([...png.data.subarray((1 * 6 + 2) * 4, (1 * 6 + 2) * 4 + 4)], [255, 0, 0, 255]);
});

test("尺寸变了：比不了，说明从多大变成多大", () => {
  assert.deepEqual(compareImages(image(8, 8, grey), image(8, 10, grey)), { reason: "尺寸从 8×8 变成 8×10" });
});
