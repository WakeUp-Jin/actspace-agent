// 「Harness 自进化的流程」四版原型的脚本（/preview/evolve/）。选定一版以后，只留那一版用到的部分。
// A、C、D 是按阶段走的：根元素的 data-phase 是当前阶段，带 data-at / data-until 的元素在 [at, until) 里有 is-on，
// 过了 at 有 is-past，怎么出现由样式定。滚到视口里自己播一遍，不循环；点了任何一步就停在那一步。
// B 跟着滚动走：--p 是整段的进度，当前那一站的 --t 是这一站里的进度。
// 开了「减少动态效果」不自己播，直接停在最后的状态（B 摊开成六段）。
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Player { go: (phase: number) => void; play: (from?: number) => void; stop: () => void; phase: () => number; }

function createPlayer(root: HTMLElement, dwell: number[], onPhase?: (phase: number, previous: number) => void): Player {
  const marked = [...root.querySelectorAll<HTMLElement>('[data-at]')].map((element) => ({
    element, at: Number(element.dataset.at), until: element.dataset.until ? Number(element.dataset.until) : Number.POSITIVE_INFINITY,
  }));
  let timers: number[] = [];
  let current = Number(root.dataset.phase ?? 0);
  const go = (phase: number) => {
    const previous = current;
    current = phase;
    root.dataset.phase = String(phase);
    for (const { element, at, until } of marked) {
      element.classList.toggle('is-on', phase >= at && phase < until);
      element.classList.toggle('is-past', phase > at);
      // 面板里一项项出现的动画挂在 is-playing 上（home.css），跟首页用同一套。
      if (element.classList.contains('ev-panel')) element.classList.toggle('is-playing', phase >= at && phase < until);
    }
    onPhase?.(phase, previous);
  };
  const stop = () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    root.removeAttribute('data-playing');
  };
  /** 从 from 这一阶段开始往后播；dwell[n] 是第 n 阶段停多久，0 或没有就停在那里。 */
  const play = (from = 1) => {
    stop();
    root.dataset.playing = '';
    go(from);
    let at = 0;
    for (let phase = from; dwell[phase]; phase += 1) {
      at += dwell[phase];
      const next = phase + 1;
      timers.push(window.setTimeout(() => { go(next); if (!dwell[next]) root.removeAttribute('data-playing'); }, at));
    }
  };
  return { go, play, stop, phase: () => current };
}

/** 进视口过半时播一次。开了「减少动态效果」直接到最后一个阶段。 */
function playOnEnter(root: HTMLElement, player: Player, last: number, target: Element = root): void {
  if (reduced() || !('IntersectionObserver' in window)) { player.go(last); return; }
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    player.play(1);
  }, { threshold: 0.5 });
  observer.observe(target);
}

/** 数字从 from 数到 to。 */
function count(element: HTMLElement, from: number, to: number, ms: number, format: (value: number) => string = String): void {
  if (reduced()) { element.textContent = format(to); return; }
  const started = performance.now();
  const tick = (now: number) => {
    const k = Math.min(1, (now - started) / ms);
    element.textContent = format(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function initializeLoop(root: HTMLElement): Player {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.ring-node')];
  const demo = root.querySelector<HTMLElement>('[data-demo]');
  const player = createPlayer(root, [0, 4200, 4600, 4800, 3600, 3200], (phase) => {
    // 彗星的位置只增不减：走到审批停住，生效以后回到顶上（第 4 格，也就是下一圈的第 0 格）。
    const pos = phase >= 6 ? 4 : Math.min(Math.max(phase - 1, 0), 3);
    if (pos < Number(root.style.getPropertyValue('--pos') || 0)) {
      // 往回跳（重播、点前面的步骤）不倒着转：先不带过渡地回到起点，再转到目标位置。
      root.classList.add('is-snap');
      root.style.setProperty('--pos', '0');
      void root.offsetWidth;
      root.classList.remove('is-snap');
    }
    root.style.setProperty('--pos', String(pos));
    tabs.forEach((tab, index) => {
      const selected = phase === index + 1 || (phase === 6 && index === 0);
      tab.setAttribute('aria-selected', String(phase === index + 1));
      tab.tabIndex = selected || (phase < 1 && index === 0) ? 0 : -1;
      tab.classList.toggle('is-done', phase > index + 1);
    });
    if (demo) demo.dataset.state = phase >= 5 ? 'approved' : 'pending';
  });
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => { player.stop(); player.go(index + 1); });
    tab.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = (index + step + tabs.length) % tabs.length;
      player.stop();
      player.go(next + 1);
      tabs[next].focus();
    });
  });
  // 审批那一步的「批准」可以自己点：点了就往下走到生效和下一轮。「撤销」回到审批。
  demo?.querySelector('[data-approve]')?.addEventListener('click', () => player.play(5));
  demo?.querySelector('[data-undo]')?.addEventListener('click', () => { player.stop(); player.go(4); });
  playOnEnter(root, player, 6);
  return player;
}

function initializeBeforeAfter(root: HTMLElement): Player {
  const meters = [...root.querySelectorAll<HTMLElement>('[data-meter]')];
  const player = createPlayer(root, [0, 3400, 2400, 1100, 1100, 1100, 1500, 2800], (phase, previous) => {
    for (const meter of meters) {
      const at = Number(meter.closest<HTMLElement>('[data-at]')?.dataset.at ?? 0);
      const [from, to] = (meter.dataset.meter ?? '0,0').split(',').map(Number);
      if (phase === at && previous < at && root.hasAttribute('data-playing')) count(meter, from, to, 2200);
      else meter.textContent = String(phase >= at ? to : from);
    }
  });
  player.go(0);
  playOnEnter(root, player, 8);
  return player;
}

function initializeOvernight(root: HTMLElement): Player {
  const clock = root.querySelector<HTMLElement>('[data-clock]');
  const status = root.parentElement?.querySelector<HTMLElement>('[data-ev-status]');
  const times = [180, 180, 184, 191, 206, 207, 552, 552];
  const format = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  // 第 6 阶段不自己往下走：停在「批准」上，等人点。
  const player = createPlayer(root, [0, 3000, 3400, 3600, 3400, 3000], (phase, previous) => {
    if (!clock) return;
    const to = times[Math.min(phase, times.length - 1)];
    if (phase > previous && previous > 0 && root.hasAttribute('data-playing')) count(clock, times[previous], to, phase === 6 ? 1800 : 700, format);
    else clock.textContent = format(to);
  });
  root.querySelector('[data-ev-approve]')?.addEventListener('click', () => {
    player.stop();
    player.go(7);
    if (status) status.textContent = '已批准，空闲后生效';
  });
  playOnEnter(root, player, 6);
  return player;
}

/** B：跟着滚动走。窄屏或「减少动态效果」不钉住（样式里摊开），这里只把每一站都设成走完的状态。 */
function initializePipeline(root: HTMLElement): void {
  const scenes = [...root.querySelectorAll<HTMLElement>('.ev-scene')];
  const stations = [...root.querySelectorAll<HTMLElement>('[data-station]')];
  const pin = root.querySelector<HTMLElement>('.ev-b-pin');
  const counters = [...root.querySelectorAll<HTMLElement>('[data-count]')];
  const flat = matchMedia('(max-width: 1080px), (prefers-reduced-motion: reduce)');
  let frame = 0;
  const finish = () => {
    root.dataset.flat = '';
    for (const scene of scenes) { scene.style.setProperty('--t', '1'); scene.classList.add('is-on'); scene.classList.remove('is-past'); }
    for (const counter of counters) counter.textContent = counter.dataset.count ?? '';
  };
  const update = () => {
    frame = 0;
    if (flat.matches || !pin) return;
    const rect = root.getBoundingClientRect();
    const top = Number.parseFloat(getComputedStyle(pin).top) || 0;
    const travel = rect.height - pin.offsetHeight;
    const progress = travel > 0 ? Math.min(1, Math.max(0, (top - rect.top) / travel)) : 0;
    // 每一站的后 18% 是停顿：内容走完以后留一小段滚动量再换下一站。
    const scaled = Math.min(progress * scenes.length, scenes.length - 0.0001);
    const index = Math.floor(scaled);
    // 第一站的前一半在这一屏滚进视口的路上就走完，钉住的时候窗口里已经有内容，不是空的。
    const entering = Math.min(1, Math.max(0, (innerHeight - rect.top) / (innerHeight - top)));
    const within = Math.min(1, (scaled - index) / 0.82);
    const local = index === 0 ? entering * 0.5 + within * 0.5 : within;
    root.style.setProperty('--p', String(progress));
    root.dataset.scene = String(index);
    scenes.forEach((scene, i) => {
      scene.classList.toggle('is-on', i === index);
      scene.classList.toggle('is-past', i < index);
      scene.style.setProperty('--t', String(i < index ? 1 : i === index ? local : 0));
      for (const counter of scene.querySelectorAll<HTMLElement>('[data-count]')) {
        counter.textContent = String(Math.round(Number(counter.dataset.count) * (i < index ? 1 : i === index ? Math.min(1, local * 1.6) : 0)));
      }
    });
    stations.forEach((station, i) => {
      station.classList.toggle('is-on', i === index);
      station.classList.toggle('is-past', i < index);
    });
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const mode = () => {
    if (flat.matches) finish();
    else { root.removeAttribute('data-flat'); update(); }
  };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', schedule);
  flat.addEventListener('change', mode);
  mode();
}

export function initializeEvolveLab(): void {
  const root = document.querySelector<HTMLElement>('[data-ev]');
  if (!root) return;
  const replay = document.querySelector<HTMLButtonElement>('[data-ev-replay]');
  const variant = root.dataset.ev;
  if (variant === 'b') {
    initializePipeline(root);
    replay?.addEventListener('click', () => root.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }));
    if (replay) replay.textContent = '回到第一站';
    return;
  }
  const player = variant === 'a' ? initializeLoop(root) : variant === 'c' ? initializeBeforeAfter(root) : initializeOvernight(root);
  replay?.addEventListener('click', () => player.play(1));
}
