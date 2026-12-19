// 候选 C 首屏的时刻切换：进入视口后每隔几秒换下一个时刻；悬停或键盘聚焦暂停，
// 点按某个时刻就停在那里，不再自动切换。减少动态效果时不自动播放，只保留手动切换。
import { createClock, playWhenVisible } from './home-stage';

const HOLD = 4200;

export function initializeMoments() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const root of document.querySelectorAll<HTMLElement>('[data-moments]')) {
    const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-moment-tab]')];
    const panels = [...root.querySelectorAll<HTMLElement>('[data-moment-panel]')];
    const windowTitle = root.querySelector<HTMLElement>('[data-moment-window]');
    if (tabs.length === 0) continue;
    const clock = createClock();
    let active = 0;
    let pinned = false;
    let paused = false;
    let visible = false;

    const show = (index: number) => {
      active = (index + tabs.length) % tabs.length;
      tabs.forEach((tab, tabIndex) => {
        const on = tabIndex === active;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      panels.forEach((panel, panelIndex) => {
        const on = panelIndex === active;
        panel.classList.toggle('on', on);
        panel.setAttribute('aria-hidden', String(!on));
      });
      if (windowTitle) windowTitle.textContent = tabs[active].dataset.window ?? '';
    };
    const schedule = () => {
      clock.stop();
      const auto = visible && !pinned && !paused && !reduced;
      root.classList.toggle('moments-auto', auto);
      if (!auto) return;
      // 重新起一轮进度线：同一个标签暂停后继续时，动画要从头走。
      const tab = tabs[active];
      tab.classList.remove('run');
      void tab.offsetWidth;
      for (const item of tabs) item.classList.toggle('run', item === tab);
      clock.at(HOLD, () => { show(active + 1); schedule(); });
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => { pinned = true; show(index); schedule(); });
      tab.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        pinned = true;
        show(active + step);
        tabs[active].focus();
        schedule();
      });
    });
    const pause = (value: boolean) => () => { paused = value; schedule(); };
    root.addEventListener('pointerenter', pause(true));
    root.addEventListener('pointerleave', pause(false));
    root.addEventListener('focusin', pause(true));
    root.addEventListener('focusout', pause(false));

    show(0);
    if (reduced) continue;
    playWhenVisible(root, () => { visible = true; schedule(); }, () => { visible = false; schedule(); });
  }
}
