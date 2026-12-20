import serverAvatar from "../../assets/avatars/server-agent.png";
import { cue } from "../cues.js";
import { beats } from "../soundtrack.js";
import { at, feature, icons } from "./shared.js";

// 「常驻服务器」：一条命令把 Agent 部署到 Linux 服务器，粘贴连接码连上；合上电脑，任务照常跑完。
// 命令是现在真实可用的那一条（在仓库目录里运行）。服务器地址用文档保留网段 203.0.113.0/24，别名 my-vps 也是编的。
const COMMAND = "pnpm deploy:dev:agent my-vps";
const STEPS = 8;

/**
 * 这一镜里每件事发生的时刻（秒，以本镜开始为零点）：
 *   term 终端出现，type 开始敲命令，typeSpeed 每秒打几个字；host 服务器卡出现，
 *   close 左边讲到「断开客户端」（0.3 秒后桌面端合上），finish 任务跑完。
 * 正片这一镜 10 秒多。短版只有 8 秒：服务器卡、合上电脑、任务跑完各落在配乐的一拍上。
 */
const FULL = { term: 0.45, type: 0.9, typeSpeed: 22, host: 3.9, close: 6.9, finish: 9.3 };
const SHORT = { term: 0.3, type: 0.5, typeSpeed: 32, host: beats(4), close: beats(7) - 0.3, finish: beats(9) };

/** topic 只有短版传（三个功能中的第几个，见 shared.js 的 feature()）；传了就按短版的节奏演。 */
export function serverScene({ duration, topic }) {
  const t = topic ? SHORT : FULL;
  const installed = t.type + COMMAND.length / t.typeSpeed + 0.4;
  const code = installed + 0.5;
  const run = t.host + 0.5;

  return feature({
    id: "server",
    duration,
    ...(topic
      ? { topic }
      : { chapter: ["04", "常驻服务器"], eyebrow: "部署到服务器", lead: "把 Agent 部署到 Linux 服务器，<br>装成系统服务常驻，开机自启。" }),
    title: ["合上电脑，", "它还在干活"],
    points: [
      { text: "一条命令，部署到你的服务器", on: t.type - 0.1 },
      { text: "粘贴连接码，电脑手机都能连", on: t.host },
      { text: "断开客户端，任务照常跑完", on: t.close },
    ],
    tone: "slate",
    visual: `
      <div class="term pop" style="${at(t.term)}">
        <p class="term-bar"><i></i><i></i><i></i><span>你的电脑 · actspace-agent 仓库目录</span></p>
        <div class="term-body">
          <p class="term-line"><i>$</i><span data-type="${COMMAND}" data-at="${t.type}" data-cps="${t.typeSpeed}"></span></p>
          <p class="term-note fade" style="${at(installed)}">ActSpace Agent installed.</p>
          <p class="term-code rise" style="${at(code)}"><em>连接码</em>actspace://203.0.113.8:4317/K7QD-M2XP</p>
        </div>
      </div>
      <div class="host card pop" style="${at(t.host)}">
        <div class="host-head">
          <span class="avatar avatar-l"><img src="${serverAvatar}" alt=""></span>
          <p class="host-name"><b>my-vps</b><span>Linux 服务器 · 系统服务 · 开机自启</span></p>
          <span class="state state-live"><i></i>运行中</span>
        </div>
        <div class="host-task">
          <b>跑完整套回归测试</b>
          <i class="bar bar-steady"><i style="--to:100%;--dur:${t.finish - run}s;${at(run)}"></i></i>
          <p class="swap swap-end">
            <span class="flip" style="${at(0, t.finish)}">第 <span data-count="1@${run} ${STEPS}@${t.finish}" data-linear></span> / ${STEPS} 步</span>
            <strong class="flip" style="${at(t.finish + 0.15)}">已完成</strong>
          </p>
        </div>
      </div>
      <div class="clients">
        <div class="client card is-closing" style="${at(t.host + 0.6)}--close:${t.close + 0.3}s;">
          <i class="client-icon">
            <span class="flip" style="${at(0, t.close + 0.3)}">${icons.laptop}</span>
            <span class="flip" style="${at(t.close + 0.45)}">${icons.laptopClosed}</span>
          </i>
          <p>
            <b>桌面端</b>
            <span class="swap">
              <span class="flip is-online" style="${at(t.host + 0.9, t.close + 0.3)}">已连接</span>
              <span class="flip" style="${at(t.close + 0.45)}">已合上 · 离线</span>
            </span>
          </p>
        </div>
        <div class="client card rise" style="${at(t.host + 0.9)}">
          <i class="client-icon">${icons.phone}</i>
          <p>
            <b>手机</b>
            <span class="swap">
              <span class="flip is-online" style="${at(t.host + 1.2, t.finish + 0.3)}">已连接 · 随时审批</span>
              <span class="flip is-online" style="${at(t.finish + 0.45)}">收到：任务已完成</span>
            </span>
          </p>
        </div>
      </div>`,
  });
}

export const server = serverScene({ duration: cue("server").duration });
