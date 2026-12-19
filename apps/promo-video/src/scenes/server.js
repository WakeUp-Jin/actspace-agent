import serverAvatar from "../../assets/avatars/server-agent.png";
import { cue } from "../cues.js";
import { at, feature, icons } from "./shared.js";

// 「常驻服务器」：一条命令把 Agent 部署到 Linux 服务器，粘贴连接码连上；合上电脑，任务照常跑完。
// 命令是现在真实可用的那一条（在仓库目录里运行）。服务器地址用文档保留网段 203.0.113.0/24，别名 my-vps 也是编的。
const COMMAND = "pnpm deploy:dev:agent my-vps";
const TYPE_AT = 0.9;
const TYPE_SPEED = 22;
const INSTALLED = TYPE_AT + COMMAND.length / TYPE_SPEED + 0.4;
const CODE = INSTALLED + 0.5;
const HOST = 3.9;
const RUN = HOST + 0.5;
const CLOSE = 6.9;
const FINISH = 9.3;
const STEPS = 8;

export const server = feature({
  id: "server",
  duration: cue("server").duration,
  chapter: ["04", "常驻服务器"],
  eyebrow: "部署到服务器",
  title: ["合上电脑，", "它还在干活"],
  lead: "把 Agent 部署到 Linux 服务器，<br>装成系统服务常驻，开机自启。",
  points: [
    { text: "一条命令，部署到你的服务器", on: 0.8 },
    { text: "粘贴连接码，电脑手机都能连", on: HOST },
    { text: "断开客户端，任务照常跑完", on: CLOSE },
  ],
  tone: "slate",
  visual: `
    <div class="term pop" style="${at(0.45)}">
      <p class="term-bar"><i></i><i></i><i></i><span>你的电脑 · actspace-agent 仓库目录</span></p>
      <div class="term-body">
        <p class="term-line"><i>$</i><span data-type="${COMMAND}" data-at="${TYPE_AT}" data-cps="${TYPE_SPEED}"></span></p>
        <p class="term-note fade" style="${at(INSTALLED)}">ActSpace Agent installed.</p>
        <p class="term-code rise" style="${at(CODE)}"><em>连接码</em>actspace://203.0.113.8:4317/K7QD-M2XP</p>
      </div>
    </div>
    <div class="host card pop" style="${at(HOST)}">
      <div class="host-head">
        <span class="avatar avatar-l"><img src="${serverAvatar}" alt=""></span>
        <p class="host-name"><b>my-vps</b><span>Linux 服务器 · 系统服务 · 开机自启</span></p>
        <span class="state state-live"><i></i>运行中</span>
      </div>
      <div class="host-task">
        <b>跑完整套回归测试</b>
        <i class="bar bar-steady"><i style="--to:100%;--dur:${FINISH - RUN}s;${at(RUN)}"></i></i>
        <p class="swap swap-end">
          <span class="flip" style="${at(0, FINISH)}">第 <span data-count="1@${RUN} ${STEPS}@${FINISH}" data-linear></span> / ${STEPS} 步</span>
          <strong class="flip" style="${at(FINISH + 0.15)}">已完成</strong>
        </p>
      </div>
    </div>
    <div class="clients">
      <div class="client card is-closing" style="${at(HOST + 0.6)}--close:${CLOSE + 0.3}s;">
        <i class="client-icon">
          <span class="flip" style="${at(0, CLOSE + 0.3)}">${icons.laptop}</span>
          <span class="flip" style="${at(CLOSE + 0.45)}">${icons.laptopClosed}</span>
        </i>
        <p>
          <b>桌面端</b>
          <span class="swap">
            <span class="flip is-online" style="${at(HOST + 0.9, CLOSE + 0.3)}">已连接</span>
            <span class="flip" style="${at(CLOSE + 0.45)}">已合上 · 离线</span>
          </span>
        </p>
      </div>
      <div class="client card rise" style="${at(HOST + 0.9)}">
        <i class="client-icon">${icons.phone}</i>
        <p>
          <b>手机</b>
          <span class="swap">
            <span class="flip is-online" style="${at(HOST + 1.2, FINISH + 0.3)}">已连接 · 随时审批</span>
            <span class="flip is-online" style="${at(FINISH + 0.45)}">收到：任务已完成</span>
          </span>
        </p>
      </div>
    </div>`,
});
