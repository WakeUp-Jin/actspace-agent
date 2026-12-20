import backendAvatar from "../../assets/avatars/companion-2.webp";
import testAvatar from "../../assets/avatars/companion-13.webp";
import frontendAvatar from "../../assets/avatars/companion-9.webp";
import coordinatorAvatar from "../../assets/avatars/space-cream.png";
import { cue } from "../cues.js";
import { beats } from "../soundtrack.js";
import { at, feature, icons, pointer } from "./shared.js";

// 「Space」：你只说目标，协调 Agent 拆任务、派成员；外面来的消息进到它这里，要紧的操作回到你手上。
// 一镜里按顺序发生几件事，各对应左边一条要点。头像是产品里 Space 和 Agent 用的那几张图。
const GOAL = "结算页改版：拆出支付模块，接口加字段，补上测试。";

/**
 * 这一镜里每件事发生的时刻（秒，以本镜开始为零点）：
 *   goal 输入框出现，type 开始打字，typeSpeed 每秒打几个字，stagger 派成员那几步错开得多快（1 是正片的节奏）；
 *   board 左边讲到「谁在做什么」，done 前端、测试两位成员先后有结果，tally 协调 Agent 改口「已有 2 件有结果」；
 *   inbox 飞书消息进来（不写就没有这一段），wait 后端成员停下来等你，allow 你点下允许。
 * 正片这一镜 13 秒多，四件事都演。
 * 短版只有 8 秒，不演外面来的消息：三位成员的状态一拍换一个（第 5、6、7 拍），第 9 拍点下允许。
 */
const FULL = { goal: 0.45, type: 0.8, typeSpeed: 20, stagger: 1, board: 4.6, done: [5.4, 6.4], tally: 6.75, inbox: 7.4, wait: 10, allow: 11.8 };
const SHORT = { goal: 0.25, type: 0.4, typeSpeed: 32, stagger: 0.6, board: beats(5) - 0.2, done: [beats(5), beats(6)], tally: beats(6) + 0.25, wait: beats(7), allow: beats(9) };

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

/** topic 只有短版传（三个功能中的第几个，见 shared.js 的 feature()）；传了就按短版的节奏演。 */
export function spaceScene({ duration, topic }) {
  const t = topic ? SHORT : FULL;
  const send = t.type + GOAL.length / t.typeSpeed + 0.25;
  const plan = send + 0.35 * t.stagger;
  const wiring = plan + 0.4 * t.stagger;
  const members = wiring + 0.4 * t.stagger;
  const working = (index) => members + (0.3 + index * 0.15) * t.stagger;

  const team = [
    { avatar: frontendAvatar, name: "前端 Agent", task: ["T1", "拆支付方式模块"], changes: [["work", working(0)], ["done", t.done[0]]] },
    { avatar: backendAvatar, name: "后端 Agent", task: ["T2", "接口加支付字段"], changes: [["work", working(1)], ["wait", t.wait], ["work", t.allow + 0.5]] },
    { avatar: testAvatar, name: "测试 Agent", task: ["T3", "补模块单测"], changes: [["work", working(2)], ["done", t.done[1]]] },
  ];

  const memberCards = team
    .map(
      ({ avatar, name, task, changes }, index) => `
        <div class="member rise" style="${at(members + index * 0.15 * t.stagger)}">
          <p class="member-head"><span class="avatar"><img src="${avatar}" alt=""></span><b>${name}</b></p>
          <p class="member-task"><em>${task[0]}</em>${task[1]}</p>
          <p class="swap">${states(changes)}</p>
        </div>`,
    )
    .join("");

  // 三条线从协调 Agent 分到三张成员卡的正中：卡片宽 306、间距 18，中心在 153、477、801。
  const wires = ["M477 0V22H153V44", "M477 0V44", "M477 0V22H801V44"]
    .map((path, index) => `<path class="wire" pathLength="1" d="${path}" style="${at(wiring + index * 0.08)}"/>`)
    .join("");

  const inbox =
    t.inbox === undefined
      ? ""
      : `
      <div class="inbox card pop" style="${at(t.inbox)}">
        <p>
          <span class="inbox-source">飞书</span><b>张三</b>结算页什么时候能上线？
          <span class="inbox-more"><em>定时</em><em>GitHub</em><em>邮件</em><em>Webhook</em></span>
        </p>
        <p class="inbox-reply rise" style="${at(t.inbox + 1.3)}"><i>${icons.reply}</i>协调 Agent 回复：前端、测试已完成，接口还在做。</p>
      </div>`;

  return feature({
    id: "space",
    duration,
    enter: 0.7,
    ...(topic
      ? { topic }
      : { chapter: ["03", "Space"], eyebrow: "多 Agent 协作", lead: "遇到大一点的事，开一个 Space：<br>你只说目标，剩下的交给协调 Agent。" }),
    title: ["一队 Agent，", "一起把事做完"],
    points: [
      { text: "协调 Agent 拆任务、派成员", on: t.type + 0.1 },
      { text: "谁在做什么，一眼看清", on: t.board },
      ...(t.inbox === undefined ? [] : [{ text: "飞书、GitHub 的消息直接进来", on: t.inbox }]),
      { text: "要紧的操作，等你决定", on: t.wait },
    ],
    tone: "peach",
    visual: `
      <div class="composer composer-s card pop" style="${at(t.goal)}">
        <i class="composer-plus">${icons.plus}</i>
        <span class="composer-text" data-type="${GOAL}" data-at="${t.type}" data-cps="${t.typeSpeed}"></span>
        <i class="composer-send press" style="${at(send)}">${icons.arrowUp}</i>
      </div>
      <div class="team">
        <div class="coordinator card pop" style="${at(plan)}">
          <span class="avatar avatar-l"><img src="${coordinatorAvatar}" alt=""></span>
          <p>
            <b>协调 Agent</b>
            <span class="swap">
              <span class="flip" style="${at(plan + 0.3, t.tally - 0.15)}">拆成 3 件事，派给 3 位成员</span>
              <span class="flip" style="${at(t.tally)}">3 件里已有 2 件有结果</span>
            </span>
          </p>
        </div>
        <svg class="team-wires" viewBox="0 0 954 44" preserveAspectRatio="none" aria-hidden="true">${wires}</svg>
        <div class="members">${memberCards}</div>
      </div>${inbox}
      <div class="ask card pop" style="${at(t.wait + 0.3)}">
        <span class="avatar"><img src="${backendAvatar}" alt=""></span>
        <p class="ask-text"><b>后端 Agent 请求运行</b><span class="mono"><i>$</i>pnpm db:migrate --env staging</span></p>
        <div class="swap swap-end">
          <span class="ask-actions flip" style="${at(0, t.allow + 0.12)}">
            <span class="btn">拒绝</span>
            <span class="aim"><span class="btn btn-solid press" style="${at(t.allow)}">允许</span>${pointer({ from: [150, 130], to: [22, 20], start: Math.min(t.wait + 0.8, t.allow - 0.75), click: t.allow })}</span>
          </span>
          <span class="badge badge-live flip" style="${at(t.allow + 0.3)}">${icons.check}已允许</span>
        </div>
      </div>`,
  });
}

export const space = spaceScene({ duration: cue("space").duration });
