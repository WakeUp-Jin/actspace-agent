// A local, self-contained view of measured layer positions. No screen recording.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const read = name => readFileSync(join(dir, name), "utf8");
const { width, height, sent } = JSON.parse(read("geometry.json"));
assert.ok([width, height, sent].every(Number.isSafeInteger));
const samples = read("cursor.csv").trim().split("\n").slice(1).map(row => {
  const [time, x, y, trail, ring] = row.split(",");
  return [Number(time), Number(x), height - Number(y), trail === "true", ring === "true"];
});
const ripple = samples.findIndex(s => s[4]);
assert.ok(ripple >= 0);
const frames = ["before", "covered", "clicked", "typed"].map((file, i) => {
  const label = ["点击前", "完全遮挡时的单窗图", "点击后", "输入后"][i];
  const data = readFileSync(join(dir, file + ".png")).toString("base64");
  return `<figure><img alt="${label}的单窗截图" src="data:image/png;base64,${data}"><figcaption>${label}</figcaption></figure>`;
});
const outline = readFileSync(join(dir, "outline.png")).toString("base64");
const strips = ["working", "conflict", "request"].map((file, i) => {
  const alt = ["独立操控", "冲突暂停后可继续", "等待 ActSpace 会话确认"][i];
  const image = readFileSync(join(dir, file + ".png")).toString("base64");
  return `<img alt="${alt}" src="data:image/png;base64,${image}">`;
}).join("");
const report = join(dir, "report.html");
writeFileSync(report, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ActSpace · 操控电脑验收</title>
<style>
body{max-width:900px;margin:4vh auto;padding:0 18px;font:16px/1.6 system-ui;color:#232139;background:#f7f6fa}
h1{font-size:26px;margin:0}p,figcaption{color:#59556c}section,figure{margin:0;background:white;border:1px solid #dedde6;border-radius:16px;padding:16px}
svg{display:block;max-height:35vh;width:100%;background:#f8f7fd;border-radius:10px}input{width:100%;accent-color:#7042cc}
output{font-variant-numeric:tabular-nums}article{display:flex;gap:12px;margin:12px 0}figure{flex:1;padding:10px}img{width:100%;display:block}figcaption{text-align:center}
.strips img{width:auto;max-width:100%;max-height:44px;margin:12px auto}
@media(max-width:520px){article{display:grid}}
</style><main><h1>操控电脑 · 原生窗口验收</h1>
<p>遮挡时，测试区收到 1 次点击和 1 个字符。恢复显示后，另一次点击触发延迟切页并输入 K9中。采样期间，前台应用与系统指针位置保持不变。</p>
<section><svg viewBox="0 0 ${width} ${height}" aria-label="独立光标位置采样">
<polyline stroke="#b2a1de" stroke-dasharray="3 4" stroke-width="2" fill="none" points="${samples.map(p => p[1] + "," + p[2]).join(" ")}"/>
<g id="tip"><circle r="20" id="ring" stroke="#824cdd" stroke-width="2" fill="none"/>
<path d="M0 0 L20 10 L12 13 L7 21 Z" fill="#7441cf" stroke="white" stroke-width="1.5"/></g></svg>
<input aria-label="按采样顺序查看光标" id="slider" type="range" min="0" max="${samples.length - 1}" value="${ripple}">
<output id="value"></output>
<p>拖动滑块查看 ${samples.length} 个实测位置。虚线连接采样点，圆环表示检测到点击反馈。点击发送完成于 ${sent} ms，首次采到波纹为 ${samples[ripple][0]} ms。</p></section>
<figure><img alt="隔离测试窗口的紫色内边框和操作光标" src="data:image/png;base64,${outline}">
<figcaption>效果预览 · 将本轮原生浮层合成到测试窗口截图，供检查边框和光标。</figcaption></figure>
<article>${frames.join("")}</article>
<p>以上四张单窗截图不含光标和边框。完全遮挡时，助手收起浮层。会话可显示状态和停止入口时，定向输入仍可用。缺少该通道时，助手拒绝输入。</p>
<section class="strips"><strong>原生控制条</strong>${strips}
<p>这些图片来自控制条本身。脚本用回调模拟查看和输入冲突，并点击原生控制条按钮，未模拟真人连续输入，也没有向系统发送全局点击。隔离采样结束后，验证首次置前及切走后不再激活。</p></section></main>
<script>
const samples = ${JSON.stringify(samples)};
const item = id => document.getElementById(id);
function show() {
  const [ms,x,y,line,ring] = samples[item("slider").value];
  item("tip").setAttribute("transform","translate("+x+" "+y+")");
  item("ring").style.display = ring ? "" : "none";
  item("value").textContent = ms + " ms · 窗内坐标 (" + x.toFixed(1) + ", " + y.toFixed(1) + ")" +
    (line ? " · 移动轨迹可见" : "") + (ring ? " · 点击反馈可见" : "");
}
item("slider").oninput = show;
show();
</script></html>`);
console.log("Report", report);
