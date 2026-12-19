import { cue } from "../cues.js";
import { at, feature, icons, pointer } from "./shared.js";

// 「自进化」分两镜讲：
//   1. 你在场时——缺一个能力，Agent 在这次会话里自己写成插件，你批准一次，下一步就用上。
//   2. 你不在时——Harness 工程师每天读历史会话，提出修改，评估过了才交给你审核。
// 画面里的字都取自产品：审批卡「修改插件 … 已批准 · 下一步生效」，详情页的依据、评估和「空闲后生效」。

// ── 1. 缺什么，它自己写 ─────────────────────────────────
const KIT = [
  { name: "工具", note: "它能做什么", plugs: ["读取文件", "编辑", "终端"] },
  { name: "上下文", note: "它看到什么", plugs: ["系统提示词", "规则", "Skills"] },
  { name: "行为", note: "它怎么做事", plugs: ["审批策略", "压缩", "子 Agent"] },
];
const REQUEST = "给我一个算日期差的工具。";
const REQUEST_AT = 3.4;
const TYPE_AT = REQUEST_AT + 0.3;
const TYPE_SPEED = 17;
const SEND = TYPE_AT + REQUEST.length / TYPE_SPEED + 0.25;
const WRITE = SEND + 0.4;
const SUBMIT = 6.6;
const APPROVE = SUBMIT + 1.6;
const GROWN = APPROVE + 1;
const USED = GROWN + 0.7;

const kitRows = KIT.map(({ name, note, plugs }, row) => {
  const start = 0.9 + row * 0.3;
  const slots = plugs.map((plug, index) => `<span class="plug pop" style="${at(start + 0.25 + index * 0.1)}"><i></i>${plug}</span>`).join("");
  const grown = row === 0 ? `<span class="plug plug-new pop" style="${at(GROWN)}"><i></i>date_diff</span>` : "";
  return `
    <div class="kit-row rise" style="${at(start)}">
      <p class="kit-name"><b>${name}</b><span>${note}</span></p>
      <p class="kit-plugs">${slots}${grown}</p>
    </div>`;
}).join("");

export const evolve = feature({
  id: "evolve",
  duration: cue("evolve").duration,
  enter: 0.7,
  chapter: ["02", "自进化"],
  eyebrow: "在会话里",
  title: ["缺什么，", "它自己写"],
  lead: "这就是自进化：Agent 给自己<br>新增、修改插件，越用越合手。",
  points: [
    { text: "工具、提示词、规则，都是插件", on: 0.8 },
    { text: "缺的能力，它自己写成插件", on: REQUEST_AT },
    { text: "写完交给你，批准一次", on: SUBMIT },
    { text: "下一步就能用，失败自动回退", on: GROWN },
  ],
  tone: "lemon",
  visual: `
    <div class="kit card pop" style="${at(0.45)}">${kitRows}</div>
    <div class="composer composer-s card pop" style="${at(REQUEST_AT)}">
      <i class="composer-plus">${icons.plus}</i>
      <span class="composer-text" data-type="${REQUEST}" data-at="${TYPE_AT}" data-cps="${TYPE_SPEED}"></span>
      <i class="composer-send press" style="${at(SEND)}">${icons.arrowUp}</i>
    </div>
    <p class="step rise" style="${at(WRITE)}">
      <i class="step-icon">${icons.pencil}</i><b>写插件</b>
      <span class="step-target mono">date-diff/index.ts</span>
      <span class="diff mono"><em class="plus">+17</em><em class="minus">−0</em></span>
      <i class="step-check pop" style="${at(WRITE + 0.5)}">${icons.check}</i>
    </p>
    <div class="ask card pop" style="${at(SUBMIT)}">
      <i class="ask-icon is-accent">${icons.plug}</i>
      <p class="ask-text"><b>修改插件 date-diff</b><span>新增工具 <em class="mono">date_diff</em></span></p>
      <div class="swap swap-end">
        <span class="ask-actions flip" style="${at(0, APPROVE + 0.12)}">
          <span class="btn">拒绝</span>
          <span class="aim"><span class="btn btn-solid press" style="${at(APPROVE)}">批准</span>${pointer({ from: [150, 170], to: [22, 20], start: SUBMIT + 0.5, click: APPROVE })}</span>
        </span>
        <span class="badge badge-live flip" style="${at(APPROVE + 0.3)}">${icons.check}已批准 · 下一步生效</span>
      </div>
    </div>
    <p class="step rise" style="${at(USED)}">
      <i class="step-icon">${icons.spark}</i><b>调用新工具</b>
      <span class="step-target mono">date_diff</span>
      <span class="step-result">相差 13 天</span>
      <i class="step-check pop" style="${at(USED + 0.45)}">${icons.check}</i>
    </p>`,
});

// ── 2. 你休息时，它在复盘 ───────────────────────────────
const EVIDENCE = 1.2;
const EVALUATE = 4;
const DECIDE = 7;
const ACCEPT = DECIDE + 1.4;

export const engineer = feature({
  id: "engineer",
  duration: cue("engineer").duration,
  enter: 0.8,
  chapter: ["02", "自进化"],
  eyebrow: "Harness 工程师",
  title: ["你休息时，", "它在复盘"],
  lead: "每天 03:00，它读完历史会话，<br>提出修改，评估后交给你审核。",
  points: [
    { text: "依据来自你的真实会话", on: EVIDENCE },
    { text: "改前改后，同一批题对比", on: EVALUATE },
    { text: "批准才生效，拒绝会留档", on: DECIDE },
  ],
  tone: "night",
  visual: `
    <p class="night-clock fade" style="${at(0.5)}"><i>${icons.moon}</i><b class="mono">03:00</b><span>读完近 7 天的会话，提出 1 条修改</span></p>
    <div class="review card pop" style="${at(0.7)}">
      <div class="review-from">
        <i>${icons.spark}</i><b>Harness 工程师</b>的修改
        <div class="swap swap-end">
          <span class="badge badge-wip flip" style="${at(0, ACCEPT + 0.12)}">待审核</span>
          <span class="badge badge-live flip" style="${at(ACCEPT + 0.3)}">${icons.check}已批准</span>
        </div>
      </div>
      <h3 class="review-title">bash 输出太长时，只留开头和结尾</h3>
      <dl class="review-row rise" style="${at(EVIDENCE)}">
        <dt>依据</dt>
        <dd>近 7 天，bash 输出占了上下文的 <b><span data-count="0@${EVIDENCE + 0.2} 34@${EVIDENCE + 1}"></span>%</b><br><b><span data-count="0@${EVIDENCE + 0.7} 9@${EVIDENCE + 1.4}"></span> 个</b>会话因此被迫压缩</dd>
      </dl>
    </div>
    <dl class="review-row review-eval card pop" style="${at(EVALUATE)}">
      <dt>评估</dt>
      <dd>
        <p class="score"><span>现在</span><i class="bar"><i style="--to:60%;${at(EVALUATE + 0.35)}"></i></i><b>12 / 20</b></p>
        <p class="score score-after"><span>改了以后</span><i class="bar"><i style="--to:70%;${at(EVALUATE + 0.95)}"></i></i><b>14 / 20</b></p>
        <p class="review-verdict pop" style="${at(EVALUATE + 1.7)}"><span class="badge badge-live">${icons.check}评估通过，多做对 2 次</span>10 道题各做 2 次</p>
      </dd>
    </dl>
    <div class="ask card pop" style="${at(DECIDE)}">
      <i class="ask-icon is-accent">${icons.spark}</i>
      <p class="ask-text"><b>由你决定</b><span>评估变差的修改，不会交给你</span></p>
      <div class="swap swap-end">
        <span class="ask-actions flip" style="${at(0, ACCEPT + 0.12)}">
          <span class="btn">拒绝</span>
          <span class="aim"><span class="btn btn-solid press" style="${at(ACCEPT)}">批准</span>${pointer({ from: [150, 130], to: [22, 20], start: DECIDE + 0.4, click: ACCEPT })}</span>
        </span>
        <span class="badge badge-live flip" style="${at(ACCEPT + 0.3)}">${icons.check}已批准 · 空闲后生效</span>
      </div>
    </div>`,
});
