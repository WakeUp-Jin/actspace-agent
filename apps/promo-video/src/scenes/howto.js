import { cue } from "../cues.js";
import { beats } from "../soundtrack.js";
import { at, feature, icons } from "./shared.js";

// 「怎么用」：下载桌面端，三步开始；想看代码的，一行命令从源码跑起来。
// 版本号和安装包格式以 GitHub Releases 为准（见 README「和其他目录的关系」）。
const PLATFORMS = [
  ["macOS", ".dmg"],
  ["Windows", ".zip"],
  ["Linux", ".tar.gz"],
];
const STEPS = [
  { icon: icons.download, title: "下载，打开", note: "三个系统都能用" },
  { icon: icons.key, title: "连上你的模型", note: "填你自己的 API Key" },
  { icon: icons.folder, title: "选文件夹，说任务", note: "它干活，你审批和检查" },
];
// 三步一拍一个，从第 4 拍起。
const FIRST_STEP = beats(3);
const SOURCE = FIRST_STEP + beats(STEPS.length) + beats(1);

const platforms = PLATFORMS.map(
  ([name, file], index) => `<p class="platform pop" style="${at(0.9 + index * 0.15)}"><b>${name}</b><span class="mono">${file}</span></p>`,
).join("");

const steps = STEPS.map(
  ({ icon, title, note }, index) => `
    <li class="start-step rise" style="${at(FIRST_STEP + beats(index))}">
      <span class="start-step-no mono">0${index + 1}</span>
      <i class="start-step-icon">${icon}</i>
      <b>${title}</b>
      <span class="start-step-note">${note}</span>
    </li>`,
).join("");

export const howto = feature({
  id: "howto",
  duration: cue("howto").duration,
  enter: 0.7,
  chapter: ["05", "怎么用"],
  eyebrow: "三步开始",
  title: ["从零到", "第一个任务"],
  lead: "下载桌面端，或者从源码运行；<br>模型用你自己的连接和 Key。",
  tone: "lemon",
  visual: `
    <div class="release card pop" style="${at(0.45)}">
      <div class="release-head">
        <i class="release-icon">${icons.download}</i>
        <p class="release-name">
          <b>ActSpace 桌面端<span class="badge badge-wip">0.2.0 RC</span></b>
          <span class="mono">github.com/WakeUp-Jin/actspace-agent/releases</span>
        </p>
      </div>
      <div class="platforms">${platforms}</div>
    </div>
    <ol class="start-steps">${steps}</ol>
    <p class="source rise" style="${at(SOURCE)}">也可以从源码运行<code><i>$</i>pnpm install && pnpm dev:log</code></p>`,
});
