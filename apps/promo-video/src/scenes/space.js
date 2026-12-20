import backendAvatar from "../../assets/avatars/companion-2.webp";
import testAvatar from "../../assets/avatars/companion-13.webp";
import frontendAvatar from "../../assets/avatars/companion-9.webp";
import coordinatorAvatar from "../../assets/avatars/space-cream.png";
import { cue } from "../cues.js";
import { at, feature, icons, pointer } from "./shared.js";

// 「Space」：你只说目标，协调 Agent 拆任务、派成员；外面来的消息进到它这里，要紧的操作回到你手上。
// 一镜里按顺序发生四件事，各对应左边一条要点。头像是产品里 Space 和 Agent 用的那几张图。
const GOAL = "结算页改版：拆出支付模块，接口加字段，补上测试。";
const TYPE_AT = 0.8;
const TYPE_SPEED = 20;
const SEND = TYPE_AT + GOAL.length / TYPE_SPEED + 0.25;
const PLAN = SEND + 0.35;
const WIRES = PLAN + 0.4;
const MEMBERS = WIRES + 0.4;
const BOARD = 4.6;
const INBOX = 7.4;
const REPLY = INBOX + 1.3;
const WAIT = 10;
const ALLOW = WAIT + 1.8;

const STATE_TEXT = { work: "工作中", done: "有结果", wait: "等你决定" };

/** 成员状态按时间换：每一项是 [状态, 出现时刻]，下一项出现时上一项让位。 */
function states(changes) {
  return changes
    .map(([state, start], index) => {
      const next = changes[index + 1]?.[1];
      const mark = state === "done" ? icons.check : "<i></i>";
      return `<span class="state state-${state} flip" style="${at(start, next === undefined ? undefined : next - 0.15)}">${mark}${STATE_TEXT[state]}</span>`;
    })
    .join("");
}

const TEAM = [
  { avatar: frontendAvatar, name: "前端 Agent", task: ["T1", "拆支付方式模块"], changes: [["work", MEMBERS + 0.3], ["done", BOARD + 0.8]] },
  { avatar: backendAvatar, name: "后端 Agent", task: ["T2", "接口加支付字段"], changes: [["work", MEMBERS + 0.45], ["wait", WAIT], ["work", ALLOW + 0.5]] },
  { avatar: testAvatar, name: "测试 Agent", task: ["T3", "补模块单测"], changes: [["work", MEMBERS + 0.6], ["done", BOARD + 1.8]] },
];

const memberCards = TEAM.map(
  ({ avatar, name, task, changes }, index) => `
    <div class="member rise" style="${at(MEMBERS + index * 0.15)}">
      <p class="member-head"><span class="avatar"><img src="${avatar}" alt=""></span><b>${name}</b></p>
      <p class="member-task"><em>${task[0]}</em>${task[1]}</p>
      <p class="swap">${states(changes)}</p>
    </div>`,
).join("");

// 三条线从协调 Agent 分到三张成员卡的正中：卡片宽 306、间距 18，中心在 153、477、801。
const wires = ["M477 0V22H153V44", "M477 0V44", "M477 0V22H801V44"]
  .map((path, index) => `<path class="wire" pathLength="1" d="${path}" style="${at(WIRES + index * 0.08)}"/>`)
  .join("");

export const space = feature({
  id: "space",
  duration: cue("space").duration,
  enter: 0.7,
  chapter: ["03", "Space"],
  eyebrow: "多 Agent 协作",
  title: ["一队 Agent，", "一起把事做完"],
  lead: "遇到大一点的事，开一个 Space：<br>你只说目标，剩下的交给协调 Agent。",
  points: [
    { text: "协调 Agent 拆任务、派成员", on: 0.9 },
    { text: "谁在做什么，一眼看清", on: BOARD },
    { text: "飞书、GitHub 的消息直接进来", on: INBOX },
    { text: "要紧的操作，等你决定", on: WAIT },
  ],
  tone: "peach",
  visual: `
    <div class="composer composer-s card pop" style="${at(0.45)}">
      <i class="composer-plus">${icons.plus}</i>
      <span class="composer-text" data-type="${GOAL}" data-at="${TYPE_AT}" data-cps="${TYPE_SPEED}"></span>
      <i class="composer-send press" style="${at(SEND)}">${icons.arrowUp}</i>
    </div>
    <div class="team">
      <div class="coordinator card pop" style="${at(PLAN)}">
        <span class="avatar avatar-l"><img src="${coordinatorAvatar}" alt=""></span>
        <p>
          <b>协调 Agent</b>
          <span class="swap">
            <span class="flip" style="${at(PLAN + 0.3, BOARD + 2)}">拆成 3 件事，派给 3 位成员</span>
            <span class="flip" style="${at(BOARD + 2.15)}">3 件里已有 2 件有结果</span>
          </span>
        </p>
      </div>
      <svg class="team-wires" viewBox="0 0 954 44" preserveAspectRatio="none" aria-hidden="true">${wires}</svg>
      <div class="members">${memberCards}</div>
    </div>
    <div class="inbox card pop" style="${at(INBOX)}">
      <p>
        <span class="inbox-source">飞书</span><b>张三</b>结算页什么时候能上线？
        <span class="inbox-more"><em>定时</em><em>GitHub</em><em>邮件</em><em>Webhook</em></span>
      </p>
      <p class="inbox-reply rise" style="${at(REPLY)}"><i>${icons.reply}</i>协调 Agent 回复：前端、测试已完成，接口还在做。</p>
    </div>
    <div class="ask card pop" style="${at(WAIT + 0.3)}">
      <span class="avatar"><img src="${backendAvatar}" alt=""></span>
      <p class="ask-text"><b>后端 Agent 请求运行</b><span class="mono"><i>$</i>pnpm db:migrate --env staging</span></p>
      <div class="swap swap-end">
        <span class="ask-actions flip" style="${at(0, ALLOW + 0.12)}">
          <span class="btn">拒绝</span>
          <span class="aim"><span class="btn btn-solid press" style="${at(ALLOW)}">允许</span>${pointer({ from: [150, 130], to: [22, 20], start: WAIT + 0.8, click: ALLOW })}</span>
        </span>
        <span class="badge badge-live flip" style="${at(ALLOW + 0.3)}">${icons.check}已允许</span>
      </div>
    </div>`,
});
