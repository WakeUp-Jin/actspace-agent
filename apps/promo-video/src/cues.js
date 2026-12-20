/**
 * 产品宣传片的分镜表：每个分镜占配乐的几拍。
 * 长度只在这里写一次，画面（scenes/）、分镜顺序（film.js）和测试都以它为准；
 * 改了这里的数字，要对一遍 soundtrack.js 里曲子的段落，保证换章节仍然落在换段落的地方。
 * 这个文件不引用图片和样式，Node 里可以直接 import。
 */
import { beats } from "./soundtrack.js";

/**
 * 把「分镜名、占几拍」的列表排成首尾相接的分镜表。短版（short/cues.js）配的是同一首曲子，也用它排。
 * @param {Array<[string, number]>} sheet
 */
export function cueSheet(sheet) {
  let next = 0;

  /** @type {Array<{ id: string, beat: number, length: number, duration: number }>} */
  const cues = sheet.map(([id, length]) => {
    const beat = next;
    next += length;
    return {
      id,
      /** 这个分镜从成片的第几拍开始。 */
      beat,
      /** 占几拍。 */
      length,
      /** 时长（秒）。 */
      duration: beats(length),
    };
  });

  return {
    cues,
    /** 全片一共几拍。 */
    totalBeats: next,
    cue(id) {
      const entry = cues.find((item) => item.id === id);
      if (!entry) throw new Error(`分镜表里没有「${id}」`);
      return entry;
    },
  };
}

// 鼓在第 12 拍进来（品牌亮相），第 60–76 拍是全曲最轻的间奏（Harness 工程师），
// 第 76 拍鼓回来（Space），第 124 拍鼓停（收尾），第 140 拍鼓再进来之前结束。
export const { cues, totalBeats, cue } = cueSheet([
  ["hook", 12],
  ["brand", 8],
  ["work", 10],
  ["control", 12],
  ["evolve", 18],
  ["engineer", 16],
  ["space", 20],
  ["server", 16],
  ["howto", 12],
  ["closing", 16],
]);
