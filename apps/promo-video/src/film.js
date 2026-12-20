/** 产品宣传片的分镜。顺序和每个分镜的长度在分镜表（cues.js）里，这里只把画面按那个顺序排好。 */
import "./styles/scenes.css";
import "./styles/cards.css";
import { cues } from "./cues.js";
import { control } from "./scenes/control.js";
import { engineer, evolve } from "./scenes/evolve.js";
import { howto } from "./scenes/howto.js";
import { brand, hook } from "./scenes/intro.js";
import { closing } from "./scenes/outro.js";
import { server } from "./scenes/server.js";
import { space } from "./scenes/space.js";
import { work } from "./scenes/work.js";

const drawn = [hook, brand, work, control, evolve, engineer, space, server, howto, closing];

export const scenes = cues.map(({ id }) => {
  const scene = drawn.find((item) => item.id === id);
  if (!scene) throw new Error(`分镜表里的「${id}」没有对应的画面`);
  return scene;
});
