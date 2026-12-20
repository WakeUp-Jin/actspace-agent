/**
 * 这个目录里的片子。默认是产品宣传片；预览页加 `?film=short`、渲染加 `--film short` 换成它的短版，`origin` 是《诞生记》。
 * 这个文件网页和 Node 脚本都会引用，所以分镜（要经 Vite 处理图片和样式）只在 scenes() 里按需加载。
 */
import { soundtrack as originSoundtrack } from "./origin/soundtrack.js";
import { soundtrack as shortSoundtrack } from "./short/cues.js";
import { soundtrack as promoSoundtrack } from "./soundtrack.js";

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

export const DEFAULT_FILM = "promo";

export const films = {
  promo: {
    title: "ActSpace 产品宣传片",
    output: "out/actspace-promo.mp4",
    stills: "out/stills",
    soundtrack: promoSoundtrack,
    scenes: async () => (await import("./film.js")).scenes,
  },
  short: {
    title: "ActSpace 三个新功能（短版）",
    output: "out/actspace-short.mp4",
    stills: "out/stills-short",
    soundtrack: shortSoundtrack,
    scenes: async () => (await import("./short/film.js")).scenes,
  },
  origin: {
    title: "ActSpace 诞生记",
    output: "out/actspace-origin.mp4",
    stills: "out/stills-origin",
    soundtrack: originSoundtrack,
    scenes: async () => (await import("./origin/film.js")).scenes,
  },
};

export function filmById(id) {
  const film = films[id];
  if (!film) throw new Error(`没有「${id}」这部片子，可选：${Object.keys(films).join("、")}`);
  return film;
}
