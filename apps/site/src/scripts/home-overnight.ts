// 「Harness 自进化的流程」：一夜的时间线（components/home/EvolveLoop.astro）。
// 页面输出时停在最后一个阶段（早上，等批准）。这段脚本跑起来以后退回凌晨；面板滚进视口就从第一步开始自己播，
// 播到早上停几秒再从头来，页面照常滚动。整夜只有一个量 at（毫秒），阶段、钟、画面里的东西出现了多少都由它算出来，
// 所以暂停就是不再往前加，点时间线就是把 at 挪到那一步。
// 什么时候不往前走：面板不在视口里；鼠标在面板上动过（移出去才继续）；手指按着；键盘焦点在面板里；
// 点了时间线上的一条（停在那一步，鼠标移开或过几秒再继续）；点了右上角的暂停；点了「批准」（停在早上，不再循环）。
// 阶段从 1 数起，和时间线的条目一一对应。状态都写在元素上，样式跟着走：
//   根元素 data-live 是脚本跑起来了，data-phase 是现在的阶段，data-morning 是钟过了早上 6 点，--dawn 是天亮了多少（0 到 1），
//   data-manual 是点了暂停，data-still 是不自己播；时间线条目 is-past 是已经过去的，is-now 是现在的，--q 是这一步走了多少（进度）；
//   画面 is-on 是现在的那张，--t 是它里面的东西出现了多少。
// 开了「减少动态效果」不自己播，停在早上，点时间线直接换画面。
// 时间线的按钮、「批准」和暂停在 HTML 里是停用 / 隐藏的，脚本跑起来才放开：没有脚本时不留点了没反应的按钮。

/** 夜里前四个阶段各播多久（毫秒）。 */
const STEPS = [3000, 3400, 3800, 3800];
/** 第五个阶段：先停一会儿（夜里的活做完了），再天亮。 */
const WAIT = 1400;
const DAWN = 1800;
/** 早上停多久再从头来。要够人看完那张卡片、把鼠标移到「批准」上。 */
const HOLD = 6000;
/** 一个阶段的前多少用来让画面里的东西出现，剩下的留着看。 */
const REVEAL = 0.62;
/** 点了时间线以后至少停多久（毫秒）。触屏没有「鼠标移开」，靠它恢复。 */
const LINGER = 5000;
/** 面板露出多少才开始播。 */
const SEEN = 0.35;
const MORNING = 6 * 60;

const minutesOf = (text: string) => { const [hours, minutes] = text.split(':').map(Number); return hours * 60 + minutes; };
const clockText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** 值没变就不写，播的时候大部分元素每帧什么都不用改。 */
const write = (element: HTMLElement, name: string, value: number) => {
  const text = value.toFixed(3);
  if (element.style.getPropertyValue(name) !== text) element.style.setProperty(name, text);
};
/** 焦点是不是键盘带来的。老浏览器不认这个选择器，当成是。 */
const keyboardFocus = (target: EventTarget | null) => {
  try { return target instanceof Element && target.matches(':focus-visible'); } catch { return true; }
};

export function initializeOvernight(): void {
  const root = document.querySelector<HTMLElement>('[data-overnight]');
  if (!root) return;
  const clock = root.querySelector<HTMLElement>('[data-clock]');
  const items = [...root.querySelectorAll<HTMLElement>('.ov-log li[data-at]')];
  const buttons = items.map((item) => item.querySelector<HTMLButtonElement>('button'));
  const cards = [...root.querySelectorAll<HTMLElement>('.ov-card')].map((element) => ({ element, at: Number(element.dataset.at) }));
  const times = items.map((item) => minutesOf(item.querySelector('time')?.textContent ?? '0:0'));
  const approve = root.querySelector<HTMLButtonElement>('[data-approve]');
  const undo = root.querySelector<HTMLButtonElement>('[data-undo]');
  const pause = root.querySelector<HTMLButtonElement>('[data-overnight-pause]');
  const status = document.querySelector<HTMLElement>('[data-overnight-status]');
  const last = items.length;
  const auto = !matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window;
  let phase = last;
  let shown = times[last - 1];

  // 整夜的时间表，毫秒：starts 是前五个阶段各从哪开始，dawnFrom 到 dawnTo 是天亮的那一段，end 是从头再来的时刻
  const starts = [0];
  for (let index = 0; index < last - 2; index += 1) starts.push(starts[index] + (STEPS[index] ?? 3400));
  const dawnFrom = starts[last - 2] + WAIT;
  const dawnTo = dawnFrom + DAWN;
  const end = dawnTo + HOLD;
  let at = end;
  let approved = false;

  const setPhase = (next: number) => {
    if (next === phase) return;
    phase = next;
    root.dataset.phase = String(next);
    items.forEach((item, index) => {
      item.classList.toggle('is-past', index + 1 < next);
      item.classList.toggle('is-now', index + 1 === next);
      if (index + 1 === next) buttons[index]?.setAttribute('aria-current', 'step');
      else buttons[index]?.removeAttribute('aria-current');
    });
    for (const card of cards) {
      card.element.classList.toggle('is-on', card.at === next);
      card.element.toggleAttribute('inert', card.at !== next);
    }
  };
  const setClock = (minutes: number) => {
    if (minutes === shown) return;
    shown = minutes;
    if (clock) clock.textContent = clockText(minutes);
    root.toggleAttribute('data-morning', minutes >= MORNING);
  };
  /** 不自己播时：直接看某个阶段的完整画面。 */
  const showWhole = (next: number) => {
    setPhase(next);
    for (const card of cards) card.element.style.removeProperty('--t');
    items.forEach((item, index) => { write(item, '--q', index + 1 < next ? 1 : 0); });
    root.style.removeProperty('--dawn');
    setClock(times[next - 1]);
  };
  /** 按 at 把整块面板摆好。 */
  const render = () => {
    let next = last;
    if (at < dawnTo) {
      next = 1;
      while (next < starts.length && at >= starts[next]) next += 1;
    }
    setPhase(next);
    const from = next === last ? dawnTo : starts[next - 1];
    const until = next === last ? end : starts[next] ?? dawnTo;
    // 画面里的东西在哪之前出现完：最后一段夜里只算天亮前停的那一会儿
    const ready = next === last - 1 ? dawnFrom : until;
    const local = next === last ? 1 : clamp((at - from) / (ready - from));
    const dawn = next === last ? 1 : clamp((at - dawnFrom) / DAWN);
    const progress = clamp((at - from) / (until - from));
    for (const card of cards) write(card.element, '--t', card.at < next ? 1 : card.at > next ? 0 : clamp(local / REVEAL));
    items.forEach((item, index) => { write(item, '--q', index + 1 < next ? 1 : index + 1 > next ? 0 : progress); });
    write(root, '--dawn', dawn);
    // 钟：夜里的阶段从这一条的时刻走到下一条的时刻；最后一段夜里先停在 04:52，天亮那一段越走越快
    if (next === last) setClock(times[last - 1]);
    else setClock(Math.round(times[next - 1] + (times[next] - times[next - 1]) * (next === last - 1 ? dawn * dawn : progress)));
  };
  /** 点时间线要跳到哪：那个阶段里东西都出现了的时刻。 */
  const seekOf = (target: number) => {
    if (target === last) return dawnTo;
    if (target === last - 1) return starts[target - 1] + WAIT * 0.9;
    return starts[target - 1] + (starts[target] - starts[target - 1]) * (REVEAL + 0.02);
  };

  // 往前走还是停着
  let seen = false;
  let manual = false;
  let hovering = false;
  let pressing = false;
  let focused = false;
  let lingerUntil = 0;
  let lingerTimer = 0;
  let running = false;
  let frame = 0;
  let before = 0;
  const tick = (now: number) => {
    at += Math.min(Math.max(now - before, 0), 100);
    before = now;
    if (approved && at >= dawnTo) at = end;
    else if (at >= end) at = 0;
    render();
    if (approved && at >= end) { running = false; return; }
    frame = requestAnimationFrame(tick);
  };
  const sync = () => {
    const run = auto && seen && !manual && !hovering && !pressing && !focused && performance.now() >= lingerUntil && !(approved && at >= end);
    if (run === running) return;
    running = run;
    if (run) { before = performance.now(); frame = requestAnimationFrame(tick); }
    else cancelAnimationFrame(frame);
  };
  const decide = (next: boolean) => {
    approved = next;
    root.toggleAttribute('data-approved', next);
    if (status) status.textContent = next ? '已批准，空闲后生效' : '已撤销';
    (next ? undo : approve)?.focus();
    if (!auto) return;
    at = next ? end : dawnTo;
    render();
    sync();
  };

  root.dataset.live = '';
  buttons.forEach((button, index) => {
    if (!button) return;
    button.disabled = false;
    button.addEventListener('click', () => {
      if (!auto) { showWhole(index + 1); return; }
      at = seekOf(index + 1);
      render();
      lingerUntil = performance.now() + LINGER;
      clearTimeout(lingerTimer);
      lingerTimer = window.setTimeout(sync, LINGER + 30);
      sync();
    });
  });
  if (approve) approve.hidden = false;
  approve?.addEventListener('click', () => decide(true));
  undo?.addEventListener('click', () => decide(false));
  if (!auto) { root.dataset.still = ''; showWhole(last); return; }

  if (pause) pause.hidden = false;
  pause?.addEventListener('click', () => {
    manual = !manual;
    root.toggleAttribute('data-manual', manual);
    pause.setAttribute('aria-label', manual ? '继续播放' : '暂停播放');
    sync();
  });
  // 鼠标：在面板里真的动过才算停在上面。页面滚动时面板滑到不动的鼠标底下，浏览器也会补发一次 pointermove（坐标不变），那种不算，
  // 不然鼠标碰巧搁在页面中间的人永远看不到它播。
  let inside = false;
  let pointerX = 0;
  let pointerY = 0;
  root.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const moved = inside && (event.clientX !== pointerX || event.clientY !== pointerY);
    inside = true;
    pointerX = event.clientX;
    pointerY = event.clientY;
    if (moved && !hovering) { hovering = true; sync(); }
  });
  root.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    inside = false;
    hovering = false;
    lingerUntil = 0;
    sync();
  });
  // 触屏：按着的时候停，松手继续
  root.addEventListener('pointerdown', (event) => { if (event.pointerType !== 'mouse') { pressing = true; sync(); } });
  const release = () => { if (pressing) { pressing = false; sync(); } };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  // 键盘：焦点在面板里就停着，Tab 出去再继续
  root.addEventListener('focusin', (event) => { focused = keyboardFocus(event.target); sync(); });
  root.addEventListener('focusout', () => { focused = false; sync(); });

  at = 0;
  render();
  // 露出一部分才开始播；整块滚出视口就回到第一步，下次进来从头看（批准过的留在早上）
  new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= SEEN) seen = true;
    else if (!entry.isIntersecting) {
      seen = false;
      inside = false;
      hovering = false;
      if (!approved) { at = 0; render(); }
    }
    sync();
  }, { threshold: [0, SEEN] }).observe(root);
}
