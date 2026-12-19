import { cue } from "../cues.js";
import { at, lines, markUrl } from "./shared.js";

// 收尾卡：一句话、全片讲过的三件事、去哪里找它。鼓在这一拍停下，后面只剩和声。
const RECAP = ["会改进自己", "多 Agent 协作", "常驻服务器"];

const recap = RECAP.map((item, index) => `<span class="pop" style="${at(2.5 + index * 0.16)}">${item}</span>`).join("");

export const closing = {
  id: "closing",
  duration: cue("closing").duration,
  enter: 0.9,
  transition: "lift",
  html: `
    <div class="stage stage-peach stage-full"></div>
    <div class="closing">
      <img class="closing-mark pop" style="${at(0.7)}" src="${markUrl}" alt="">
      <h1 class="display closing-line">${lines(["给下一个问题，", "一个<em>空间</em>。"], 1.1, { step: 0.2 })}</h1>
      <p class="closing-recap">${recap}</p>
      <div class="closing-links">
        <p class="rise" style="${at(3.5)}"><span>开源</span><b>github.com/WakeUp-Jin/actspace-agent</b></p>
        <p class="rise" style="${at(3.75)}"><span>官网</span><b>actspace.top</b></p>
      </div>
      <p class="closing-foot fade" style="${at(4.4)}">ActSpace<i></i>会改进自己的本地 Agent 工作台<i></i>Apache-2.0</p>
    </div>`,
};
