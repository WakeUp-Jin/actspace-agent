// 首页上的三组标签：「Harness 自进化的流程」的四步（竖排，上下键），以及「用 Space 协调多个 Agent」和「每一步都可观测」
// 两组大图页签（横排，左右键）。点击或方向键切换，到头了绕回另一头，Home / End 到第一个和最后一个；面板用 hidden 切换。
// 换过去的那块面板带上 data-enter，样式据此播一次进场（图淡入上移）；页面刚打开时不播。
export function initializeTabs(root: ParentNode = document): void {
  for (const list of root.querySelectorAll<HTMLElement>('[role="tablist"]')) {
    const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const [next, prev] = list.getAttribute('aria-orientation') === 'vertical' ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
    const select = (tab: HTMLButtonElement, focus = false) => {
      const changed = tab.getAttribute('aria-selected') !== 'true';
      for (const item of tabs) {
        const on = item === tab;
        item.setAttribute('aria-selected', String(on));
        item.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(item.getAttribute('aria-controls') ?? '');
        if (!panel) continue;
        panel.hidden = !on;
        if (changed) panel.toggleAttribute('data-enter', on);
      }
      if (focus) tab.focus();
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', (event) => {
        const step = event.key === next ? 1 : event.key === prev ? -1 : 0;
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : step ? (index + step + tabs.length) % tabs.length : -1;
        if (target < 0) return;
        event.preventDefault();
        select(tabs[target], true);
      });
    });
  }
}
