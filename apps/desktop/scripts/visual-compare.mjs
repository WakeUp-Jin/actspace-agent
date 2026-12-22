/** 截图比对（test-visual.mjs）里「两张图一样不一样」的那一步。和浏览器无关，单独放着好测。 */
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

/**
 * 逐像素比两张 PNG（文件内容）。一样返回 null；不一样返回 `{ reason, diff? }`：
 * reason 是一句说明，diff 是标出变了的像素的 PNG，尺寸不同时没有。
 */
export function compareImages(expected, actual) {
  const [before, after] = [PNG.sync.read(expected), PNG.sync.read(actual)];
  if (before.width !== after.width || before.height !== after.height) {
    return { reason: `尺寸从 ${before.width}×${before.height} 变成 ${after.width}×${after.height}` };
  }
  const diff = new PNG({ width: after.width, height: after.height });
  // threshold 0、includeAA：差一级颜色、只差在抗锯齿的边上也算。浏览器、字体、时间都是定死的，同一份代码画出来的图逐像素相同；
  // pixelmatch 默认的阈值（0.1）下，一块灰色整体偏二十几级都查不出来，颜色 token 的改动就漏过去了。
  const changed = pixelmatch(before.data, after.data, diff.data, after.width, after.height, { threshold: 0, includeAA: true });
  if (changed === 0) return null;
  let largest = 0;
  for (let at = 0; at < after.data.length; at++) largest = Math.max(largest, Math.abs(after.data[at] - before.data[at]));
  const share = ((changed / (after.width * after.height)) * 100).toFixed(2);
  // 最大的色差用来分辨是哪一类：界面改动通常差几十级，只差一两级的多半是渲染环境不一样。
  return { reason: `${changed} 个像素不一样（占 ${share}%），颜色最多差 ${largest} 级（满 255）`, diff: PNG.sync.write(diff) };
}
