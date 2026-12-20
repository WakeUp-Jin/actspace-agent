/**
 * 配乐：一首现成的曲子，不再用脚本合成。
 *
 * 《The Good Times》，HoliznaCC0，专辑《Be Happy With Who You Are》，CC0 1.0（公有领域，可商用、不需要署名）。
 * 音频不入库：渲染或预览前由 scripts/lib/soundtrack.mjs 下载到 .cache/music/。
 *
 * 曲子是 90 拍/分、四拍一小节，全长 52 小节，十六小节一个来回：四小节不带鼓，接十二小节带鼓。
 * 按小节看各频段的能量量出来的（高频里有没有镲和军鼓，就是鼓在不在）：
 *
 *   1–4     只有和声
 *   5–16    鼓进来
 *   17–20   只剩和声，没有贝斯，全曲最轻
 *   21–32   鼓回来
 *   33–36   鼓停，和声和贝斯还在
 *   37–48   鼓再进来
 *   49–52   尾奏，和第 17–20 小节一样轻
 *
 * 成片从第 2 小节开始用，到第 37 小节之前结束：开场占 3 小节，品牌亮相落在鼓进来的那一拍；
 * 最轻的间奏给「你休息时，它在复盘」，鼓回来时一队 Agent 开工；鼓停的那一拍换到收尾卡。
 * 所以分镜时长一律写成拍数（cues.js），换曲子时改这里的 bpm、start 和 sections，测试会对一遍这几个落点。
 */
export const soundtrack = {
  title: "The Good Times",
  artist: "HoliznaCC0",
  license: "CC0 1.0",
  page: "https://freemusicarchive.org/music/holiznacc0/be-happy-with-who-you-are/the-good-times/",
  url: "https://files.freemusicarchive.org/storage-freemusicarchive-org/tracks/4e5GjL0fiBnn8ZtCegJ7U337KfG91HXRzDjE3mkg.mp3",
  file: "music/the-good-times.mp3",
  bpm: 90,
  /** 成片第 0 秒对应曲子的第几秒：第 2 小节的第一拍。 */
  start: 4 * (60 / 90),
};

/** 曲子换段落的地方，写成成片的第几拍（成片从第 2 小节起，所以第 n 小节是第 4 × (n − 2) 拍）。 */
export const sections = {
  /** 第 5 小节：鼓进来。 */
  drumsIn: 12,
  /** 第 17 小节：只剩和声，全曲最轻。 */
  quiet: 60,
  /** 第 21 小节：鼓回来。 */
  drumsBack: 76,
  /** 第 33 小节：鼓停，和声还在。 */
  drumsOut: 124,
  /** 第 37 小节：鼓再进来。成片在这之前结束。 */
  drumsAgain: 140,
};

/** 拍数换成秒。 */
export const beats = (count) => Number(((count * 60) / soundtrack.bpm).toFixed(4));
