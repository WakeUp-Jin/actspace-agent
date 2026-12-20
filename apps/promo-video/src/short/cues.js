/**
 * 短版的分镜表和它用的那一段配乐。32 秒，只讲三个新功能，发社交平台用。
 *
 * 曲子和产品宣传片是同一首（../soundtrack.js，那里有它的段落），短版取第 23–34 小节：
 *
 *   第 23 小节      开场卡，第一拍就有鼓
 *   第 24–32 小节   三个功能，各三小节
 *   第 33–34 小节   鼓停，收尾卡（正片的收尾卡也落在这一拍）
 *
 * 每一镜都从小节线开始；镜头里的动作对着拍子，写在 ../scenes/ 各文件的 SHORT 里。
 * 这个文件不引用图片和样式，Node 里可以直接 import。
 */
import { cueSheet } from "../cues.js";
import { soundtrack as track } from "../soundtrack.js";

/** 成片从曲子第几小节的第一拍开始。 */
export const FIRST_BAR = 23;

/** 画面比声音早一帧：第一下鼓完整地留在片头，换镜头也略早于起音，看着是齐的；晚了就像慢半拍。 */
export const PICTURE_LEAD = 1 / 30;

export const soundtrack = {
  ...track,
  /** 成片第 0 秒对应曲子的第几秒。 */
  start: ((FIRST_BAR - 1) * 4 * 60) / track.bpm - PICTURE_LEAD,
  /** 开头就在鼓点上，不能像正片那样淡入 0.3 秒；只留 0.02 秒，去掉从曲子中间切入的那一下爆音。 */
  fadeIn: 0.02,
};

export const { cues, totalBeats, cue } = cueSheet([
  ["hook", 4],
  ["evolve", 12],
  ["space", 12],
  ["server", 12],
  ["closing", 8],
]);
