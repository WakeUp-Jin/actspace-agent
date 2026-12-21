// 「Harness 自进化的流程」：滚到这一屏时，四步自己走一遍，停在「你决定」，不循环。
// 每一步里的内容怎么出现由样式定（.step-panel.is-playing，见 home.css）；这里只管什么时候换下一步。
// 点了任何一步、用键盘换了步就停下，内容立刻显示完整。开了「减少动态效果」不播。
// 窄屏（四块界面不再叠在同一格，换步会让下面的内容跳）只播第一步的进场，不自动换步。
const STACKED = '(max-width: 1080px)';
/** 前三步各停多久（毫秒），要比这一步里最后一项出现的时间长，留出看一眼的余量。 */
const DWELL = [3600, 4200, 4600];

export function initializeEvolveLoop(): void {
  const root = document.querySelector<HTMLElement>('[data-loop]');
  if (!root || !('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls') ?? ''));
  let timers: number[] = [];
  let own = false;

  const show = (index: number) => {
    own = true;
    tabs[index].click();
    own = false;
    panels.forEach((panel, i) => { panel?.classList.toggle('is-playing', i === index); });
  };
  const stop = () => {
    timers.forEach(clearTimeout);
    timers = [];
    observer.disconnect();
    root.removeAttribute('data-armed');
    for (const panel of panels) panel?.classList.remove('is-playing');
  };
  const play = () => {
    root.removeAttribute('data-armed');
    show(0);
    if (matchMedia(STACKED).matches) return;
    let at = 0;
    DWELL.forEach((ms, index) => {
      at += ms;
      timers.push(window.setTimeout(() => show(index + 1), at));
    });
  };

  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    play();
  }, { threshold: 0.55 });
  for (const tab of tabs) {
    tab.addEventListener('click', () => { if (!own) stop(); });
    tab.addEventListener('keydown', (event) => { if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') stop(); });
  }
  // 等播的时候先把第一步的内容藏起来，不然会先看到整块再闪一下重新出现。
  root.dataset.armed = '';
  observer.observe(root.querySelector('.loop-stage') ?? root);
}
