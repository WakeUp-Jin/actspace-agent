import { cue } from "../cues.js";
import { at, lines, markUrl, topicPill } from "./shared.js";

// 收尾卡：一句话、全片讲过的三件事、去哪里找它。鼓在这一拍停下，后面只剩和声。
const RECAP = ["会改进自己", "多 Agent 协作", "常驻服务器"];

/**
 * 卡上每一样出现的时刻（秒，以本镜开始为零点）：enter 是入场转场的时长，lineStep、recapStep 是两行字、三个胶囊各自错开多少。
 * 正片的收尾卡有 10 秒多，一样一样慢慢出。短版只有 5 秒多：前两秒多出齐，剩下的时间留给观众记地址。
 */
const FULL = { enter: 0.9, mark: 0.7, line: 1.1, lineStep: 0.2, recap: 2.5, recapStep: 0.16, links: 3.5, foot: 4.4 };
const SHORT = { enter: 0.7, mark: 0.4, line: 0.55, lineStep: 0.14, recap: 1.2, recapStep: 0.1, links: 1.7, foot: 2.2 };

/** topics 只有短版传：中间那一排换成开场卡上的几个功能，节奏也按短版的来。 */
export function closingScene({ duration, topics }) {
  const t = topics ? SHORT : FULL;
  const recap = topics
    ? topics.map((name, index) => topicPill({ number: index + 1, name }, at(t.recap + index * t.recapStep)))
    : RECAP.map((item, index) => `<span class="recap pop" style="${at(t.recap + index * t.recapStep)}">${item}</span>`);

  return {
    id: "closing",
    duration,
    enter: t.enter,
    transition: "lift",
    html: `
      <div class="stage stage-peach stage-full"></div>
      <div class="closing">
        <img class="closing-mark pop" style="${at(t.mark)}" src="${markUrl}" alt="">
        <h1 class="display closing-line">${lines(["给下一个问题，", "一个<em>空间</em>。"], t.line, { step: t.lineStep })}</h1>
        <p class="closing-recap">${recap.join("")}</p>
        <div class="closing-links">
          <p class="rise" style="${at(t.links)}"><span>开源</span><b>github.com/WakeUp-Jin/actspace-agent</b></p>
          <p class="rise" style="${at(t.links + 0.25)}"><span>官网</span><b>actspace.top</b></p>
        </div>
        <p class="closing-foot fade" style="${at(t.foot)}">ActSpace<i></i>会改进自己的本地 Agent 工作台<i></i>Apache-2.0</p>
      </div>`,
  };
}

export const closing = closingScene({ duration: cue("closing").duration });
