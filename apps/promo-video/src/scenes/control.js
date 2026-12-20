import { cue } from "../cues.js";
import { at, feature, icons, pointer } from "./shared.js";

// 「看得见，管得住」：上下文、审批、用量三件事一镜带过——这是底子，篇幅留给后面的新东西。
// 右边按时间依次发生三件事，左边对应的要点跟着亮。
const FILL = 0.9;
const FULL = 1.5;
const COMPACT = FILL + FULL + 0.4;
const SETTLE = 0.6;
const ASK = COMPACT + SETTLE + 0.3;
const CLICK = ASK + 1.45;
const USAGE = CLICK + 0.95;

const visual = `
  <div class="meter card pop" style="${at(0.45)}">
    <p class="meter-head">
      <span>当前上下文</span>
      <span class="badge badge-live pop" style="${at(COMPACT + 0.1)}">${icons.check}已自动压缩</span>
    </p>
    <p class="meter-figure">
      <b class="mono"><span data-count="42@${FILL} 161@${FILL + FULL} 161@${COMPACT} 65.9@${COMPACT + SETTLE}" data-digits="1"></span>K</b>
      <span class="meter-total">/ 200K tokens</span>
      <span class="meter-percent mono"><span data-count="21@${FILL} 80@${FILL + FULL} 80@${COMPACT} 33@${COMPACT + SETTLE}"></span>%</span>
    </p>
    <div class="meter-bar">
      <i class="meter-fill" style="--fill:${FILL}s;--full:${FULL}s;--compact:${COMPACT}s;--settle:${SETTLE}s;"></i>
      <i class="meter-mark"><span class="mono">自动压缩 ≈160K</span></i>
    </div>
  </div>
  <div class="ask card pop" style="${at(ASK)}">
    <i class="ask-icon">${icons.shield}</i>
    <p class="ask-text"><b>运行项目测试</b><span class="mono"><i>$</i>pnpm test</span></p>
    <div class="swap swap-end">
      <span class="ask-actions flip" style="${at(0, CLICK + 0.12)}">
        <span class="btn">拒绝</span>
        <span class="aim"><span class="btn btn-solid press" style="${at(CLICK)}">运行</span>${pointer({ from: [150, 170], to: [22, 20], start: ASK + 0.45, click: CLICK })}</span>
      </span>
      <span class="badge badge-live flip" style="${at(CLICK + 0.3)}">${icons.check}已允许</span>
    </div>
  </div>
  <p class="done card pop" style="${at(CLICK + 0.45)}">
    <i>${icons.check}</i><b>18 个测试全部通过</b><span class="mono">Tests 18 passed (18)</span>
  </p>
  <p class="usage card pop" style="${at(USAGE)}">
    <i>${icons.gauge}</i><b>本轮用量</b><span class="mono">73.5K tokens · 1 分 37 秒</span>
  </p>`;

export const control = feature({
  id: "control",
  duration: cue("control").duration,
  chapter: ["01", "是什么"],
  eyebrow: "全程可控",
  title: ["看得见，", "管得住"],
  lead: "上下文、权限和用量，<br>都摆在你面前。",
  points: [
    { text: "上下文用了多少，随时可查", on: 0.8 },
    { text: "写文件、跑命令，先问你", on: ASK },
    { text: "每一轮的用量，都有记录", on: USAGE - 0.1 },
  ],
  tone: "mint",
  visual,
});
