/**
 * 短版的分镜：开场卡、三个功能、收尾卡。
 * 画面就是产品宣传片里的那几镜（../scenes/），那边改了文案或界面，这里跟着变；这里只定顺序和「三个功能中的第几个」。
 * 每一镜多长在 cues.js 里，镜头里的节奏在各分镜文件的 SHORT 里。
 */
import "../styles/scenes.css";
import "../styles/cards.css";
import "./vertical.css";
import { evolveScene } from "../scenes/evolve.js";
import { opener } from "../scenes/intro.js";
import { closingScene } from "../scenes/outro.js";
import { serverScene } from "../scenes/server.js";
import { spaceScene } from "../scenes/space.js";
import { cue, cues } from "./cues.js";

const TOPICS = ["自进化", "Space", "常驻服务器"];
const topic = (name) => ({ number: TOPICS.indexOf(name) + 1, total: TOPICS.length, name });

const drawn = [
  opener({ id: "hook", duration: cue("hook").duration, topics: TOPICS }),
  evolveScene({ duration: cue("evolve").duration, topic: topic("自进化") }),
  spaceScene({ duration: cue("space").duration, topic: topic("Space") }),
  serverScene({ duration: cue("server").duration, topic: topic("常驻服务器") }),
  closingScene({ duration: cue("closing").duration, topics: TOPICS }),
];

export const scenes = cues.map(({ id }) => {
  const scene = drawn.find((item) => item.id === id);
  if (!scene) throw new Error(`短版的分镜表里的「${id}」没有对应的画面`);
  return scene;
});
