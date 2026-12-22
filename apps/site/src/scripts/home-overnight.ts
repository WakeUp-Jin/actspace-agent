// 「Harness 自进化的流程」：一夜的时间线（components/home/EvolveLoop.astro）。
// 页面输出时停在最后一个阶段（早上，等批准）。这段脚本跑起来以后退回凌晨，滚到这一屏时从头播一遍，
// 播到「等你批准」停住，不循环，「批准」要人自己点。
// 阶段从 1 数起，和时间线的条目一一对应；根元素的 data-phase 是现在看的阶段（0 是等播），
// 时间线条目和右边的画面上 data-at 等于它的那一个带 is-on。样式里夜色和晨色、每张画面怎么出现都跟着这几个标记走。
// 点时间线上任何一条就停下自动播放，整条时间线立刻露出来，之后点哪条看哪条。
// 开了「减少动态效果」不自己播，停在早上，时间线照样能点。
// 时间线的按钮和「批准」在 HTML 里是停用 / 隐藏的，脚本跑起来才放开：没有脚本时不留点了没反应的按钮。
/** 夜里每个阶段停多久（毫秒），要比这一阶段里最后一项出现的时间长，留出看一眼的余量。 */
const DWELL = [3000, 3400, 3800, 3800, 2600];
/** 播完以后 data-playing 再留一会儿：夜色变晨色的慢过渡靠它。 */
const SETTLE = 2600;

const minutesOf = (text: string) => { const [hours, minutes] = text.split(':').map(Number); return hours * 60 + minutes; };
const clockText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export function initializeOvernight(): void {
  const root = document.querySelector<HTMLElement>('[data-overnight]');
  if (!root) return;
  const clock = root.querySelector<HTMLElement>('[data-clock]');
  const items = [...root.querySelectorAll<HTMLElement>('.ov-log li[data-at]')];
  const buttons = items.map((item) => item.querySelector<HTMLButtonElement>('button'));
  const cards = [...root.querySelectorAll<HTMLElement>('.ov-card')];
  const times = items.map((item) => minutesOf(item.querySelector('time')?.textContent ?? '0:0'));
  const approve = root.querySelector<HTMLButtonElement>('[data-approve]');
  const undo = root.querySelector<HTMLButtonElement>('[data-undo]');
  const replay = document.querySelector<HTMLButtonElement>('[data-overnight-replay]');
  const status = document.querySelector<HTMLElement>('[data-overnight-status]');
  const last = items.length;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let phase = last;
  let reached = last;
  let timers: number[] = [];
  let frame = 0;

  /** 钟从一个时刻数到另一个时刻。 */
  const runClock = (from: number, to: number, ms: number) => {
    if (!clock) return;
    const started = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - started) / ms);
      clock.textContent = clockText(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
      frame = k < 1 ? requestAnimationFrame(tick) : 0;
    };
    frame = requestAnimationFrame(tick);
  };
  const show = (next: number, counting = false) => {
    const previous = phase;
    phase = next;
    reached = Math.max(reached, next);
    root.dataset.phase = String(next);
    items.forEach((item, index) => {
      item.classList.toggle('is-on', index < reached);
      if (index + 1 === next) buttons[index]?.setAttribute('aria-current', 'step');
      else buttons[index]?.removeAttribute('aria-current');
    });
    for (const card of cards) card.classList.toggle('is-on', Number(card.dataset.at) === next);
    cancelAnimationFrame(frame);
    const to = times[Math.max(next, 1) - 1];
    if (counting && previous >= 1 && next > previous) runClock(times[previous - 1], to, next === last ? 1800 : 700);
    else if (clock) clock.textContent = clockText(to);
  };
  const stop = () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    root.removeAttribute('data-playing');
  };
  const play = () => {
    stop();
    root.removeAttribute('data-approved');
    root.dataset.playing = '';
    reached = 0;
    show(1);
    let at = 0;
    DWELL.forEach((ms, index) => {
      at += ms;
      timers.push(window.setTimeout(() => show(index + 2, true), at));
    });
    timers.push(window.setTimeout(stop, at + SETTLE));
  };
  const decide = (approved: boolean) => {
    root.toggleAttribute('data-approved', approved);
    if (status) status.textContent = approved ? '已批准，空闲后生效' : '已撤销';
    (approved ? undo : approve)?.focus();
  };

  buttons.forEach((button, index) => {
    if (button) button.disabled = false;
    button?.addEventListener('click', () => {
      stop();
      reached = last;
      show(index + 1);
    });
  });
  if (approve) approve.hidden = false;
  approve?.addEventListener('click', () => decide(true));
  undo?.addEventListener('click', () => decide(false));

  if (still || !('IntersectionObserver' in window)) return;
  if (replay) replay.hidden = false;
  replay?.addEventListener('click', play);
  // 等播：退回凌晨，时间线和画面都先收起来，只剩一只停在 03:00 的钟。
  reached = 0;
  show(0);
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    play();
  }, { threshold: 0.7 });
  observer.observe(root.querySelector('.ov-stage') ?? root);
}
