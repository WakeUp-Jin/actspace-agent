// 「Harness 自进化的流程」：一夜的时间线（components/home/EvolveLoop.astro）。
// 页面输出时停在最后一个阶段（早上，等批准）。这段脚本跑起来以后，面板钉在视口里，这一夜跟着滚动走：
// 往下滚，钟往前走，画面里的东西一项项出现，换到下一个阶段，最后天亮；往回滚就倒回去。没有定时器，不会自己播。
// 「批准」要人自己点。点时间线上的一条，页面滚到那个阶段。
// 阶段从 1 数起，和时间线的条目一一对应。状态都写在元素上，样式跟着走：
//   根元素 data-phase 是现在的阶段，data-morning 是钟过了早上 6 点，--dawn 是天亮了多少（0 到 1），--p 是整夜走了多少；
//   时间线条目 is-past 是已经过去的，is-now 是现在的；画面 is-on 是现在的那张，--t 是它里面的东西出现了多少。
// 钉住的条件是面板在页头下面放得下一整块，并且没开「减少动态效果」。不满足时不钉，停在早上，点时间线直接换画面。
// 时间线的按钮和「批准」在 HTML 里是停用 / 隐藏的，脚本跑起来才放开：没有脚本时不留点了没反应的按钮。

/** 前四个阶段各占多少滚动距离，单位是 unit（约 0.3 个视口高）。第一个阶段在面板钉住之前已经走了一段，所以短。
    整夜加起来约 1.5 个视口高：再长，下面的「ActSpace 有何不同」离页首太远；再短，滚一下就跳过一个阶段。 */
const SPANS = [0.5, 1, 1.05, 1.05];
/** 第五个阶段：先停一会儿（夜里的活做完了），再用一段距离天亮；天亮以后留一小段才松开。 */
const WAIT = 0.4;
const DAWN = 0.7;
const TAIL = 0.25;
/** 一个阶段的前多少用来让画面里的东西出现，剩下的留着看。 */
const REVEAL = 0.72;
/** 面板离钉住的位置还有多少个视口高时，第一个阶段就开始走。 */
const LEAD = 0.4;
/** 钉住时面板上下至少留的空（像素）。 */
const GAP = 12;
const MORNING = 6 * 60;

const minutesOf = (text: string) => { const [hours, minutes] = text.split(':').map(Number); return hours * 60 + minutes; };
const clockText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** 值没变就不写，滚动时大部分帧什么都不用改。 */
const write = (element: HTMLElement, name: string, value: number) => {
  const text = value.toFixed(3);
  if (element.style.getPropertyValue(name) !== text) element.style.setProperty(name, text);
};

export function initializeOvernight(): void {
  const root = document.querySelector<HTMLElement>('[data-overnight]');
  if (!root) return;
  const track = root.closest<HTMLElement>('[data-overnight-track]');
  const pin = root.parentElement;
  const clock = root.querySelector<HTMLElement>('[data-clock]');
  const items = [...root.querySelectorAll<HTMLElement>('.ov-log li[data-at]')];
  const buttons = items.map((item) => item.querySelector<HTMLButtonElement>('button'));
  const cards = [...root.querySelectorAll<HTMLElement>('.ov-card')].map((element) => ({ element, at: Number(element.dataset.at) }));
  const times = items.map((item) => minutesOf(item.querySelector('time')?.textContent ?? '0:0'));
  const approve = root.querySelector<HTMLButtonElement>('[data-approve]');
  const undo = root.querySelector<HTMLButtonElement>('[data-undo]');
  const status = document.querySelector<HTMLElement>('[data-overnight-status]');
  const last = items.length;
  let phase = last;
  let shown = times[last - 1];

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
    for (const card of cards) card.element.classList.toggle('is-on', card.at === next);
  };
  const setClock = (minutes: number) => {
    if (minutes === shown) return;
    shown = minutes;
    if (clock) clock.textContent = clockText(minutes);
    root.toggleAttribute('data-morning', minutes >= MORNING);
  };
  /** 不钉住时：直接看某个阶段的完整画面。 */
  const showWhole = (next: number) => {
    setPhase(next);
    for (const card of cards) card.element.style.removeProperty('--t');
    root.style.removeProperty('--dawn');
    root.style.removeProperty('--p');
    setClock(times[next - 1]);
  };
  const decide = (approved: boolean) => {
    root.toggleAttribute('data-approved', approved);
    if (status) status.textContent = approved ? '已批准，空闲后生效' : '已撤销';
    (approved ? undo : approve)?.focus();
  };

  // 钉住以后的量，都是像素，从「面板刚到钉住的位置」算起：starts 是前五个阶段各从哪开始，
  // dawnFrom 到 dawnTo 是天亮的那一段，length 是总共要滚多远。
  let pinned = false;
  let top = 0;
  let starts: number[] = [];
  let dawnFrom = 0;
  let dawnTo = 0;
  let length = 0;
  let lead = 0;
  let frame = 0;
  let width = 0;
  let height = 0;

  const measure = () => {
    if (!track || !pin) return;
    width = window.innerWidth;
    height = window.innerHeight;
    // 先按钉住的排法量高度（窄屏钉住时时间线收成一行），放不下再退回去
    track.dataset.scroll = '';
    const header = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--site-header-height')) || 0;
    const room = height - header;
    const panel = pin.offsetHeight;
    if (panel + GAP * 2 > room) {
      delete track.dataset.scroll;
      track.style.removeProperty('height');
      pin.style.removeProperty('top');
      if (pinned) showWhole(last);
      pinned = false;
      return;
    }
    const unit = Math.min(Math.max(height * 0.3, 210), 320);
    lead = height * LEAD;
    let at = 0;
    starts = [-lead, ...items.slice(0, last - 2).map((_, index) => (at += (SPANS[index] ?? 1) * unit))];
    dawnFrom = at + WAIT * unit;
    dawnTo = dawnFrom + DAWN * unit;
    length = dawnTo + TAIL * unit;
    top = header + Math.max(GAP, (room - panel) / 2);
    pin.style.top = `${top}px`;
    track.style.height = `${panel + length}px`;
    pinned = true;
  };
  const update = () => {
    frame = 0;
    if (!pinned || !track) return;
    const y = top - track.getBoundingClientRect().top;
    let next = last;
    if (y < dawnTo) {
      next = 1;
      while (next < starts.length && y >= starts[next]) next += 1;
    }
    setPhase(next);
    const from = starts[next - 1] ?? dawnTo;
    const to = starts[next] ?? dawnFrom;
    const local = next === last ? 1 : clamp((y - from) / (to - from));
    const dawn = next === last ? 1 : clamp((y - dawnFrom) / (dawnTo - dawnFrom));
    for (const card of cards) write(card.element, '--t', card.at < next ? 1 : card.at > next ? 0 : clamp(local / REVEAL));
    write(root, '--dawn', dawn);
    write(root, '--p', clamp((y + lead) / (dawnTo + lead)));
    // 钟：夜里的阶段从这一条的时刻走到下一条的时刻；最后一段夜里先停在 04:52，天亮那一段越走越快
    if (next === last) setClock(times[last - 1]);
    else setClock(Math.round(times[next - 1] + (times[next] - times[next - 1]) * (next === last - 1 ? dawn * dawn : local)));
  };
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
  /** 点时间线要滚到哪：那个阶段里东西都出现了的位置。 */
  const offsetOf = (at: number) => {
    if (at === last) return (dawnTo + length) / 2;
    const from = starts[at - 1];
    const to = starts[at] ?? dawnFrom;
    return Math.max(0, from + (to - from) * 0.85);
  };

  buttons.forEach((button, index) => {
    if (!button) return;
    button.disabled = false;
    button.addEventListener('click', () => {
      if (!pinned || !track) { showWhole(index + 1); return; }
      window.scrollTo({ top: window.scrollY + track.getBoundingClientRect().top - top + offsetOf(index + 1), behavior: 'smooth' });
    });
  });
  if (approve) approve.hidden = false;
  approve?.addEventListener('click', () => decide(true));
  undo?.addEventListener('click', () => decide(false));

  if (!track || !pin || matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
  const refresh = () => { measure(); update(); };
  refresh();
  // 只在面板附近才听滚动；离开以后再算一次，停在两头的状态上
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) window.addEventListener('scroll', onScroll, { passive: true });
    else window.removeEventListener('scroll', onScroll);
    update();
  }, { rootMargin: '100% 0px' }).observe(track);
  // 手机上滚动时地址栏收起会改视口高度，这种小变化不重算，不然滚着滚着阶段的位置会跳
  window.addEventListener('resize', () => { if (window.innerWidth !== width || Math.abs(window.innerHeight - height) > 150) refresh(); });
  window.addEventListener('load', refresh, { once: true });
  void document.fonts?.ready.then(refresh);
}
