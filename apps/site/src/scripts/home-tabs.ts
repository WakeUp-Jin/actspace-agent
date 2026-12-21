// 首页上的两组标签：「它怎么改自己」的四步（竖排，上下键）和「全程看得见，要用的都有」的九个页签（横排，左右键）。
// 点击或方向键切换，到头了绕回另一头；面板用 hidden 切换。
export function initializeTabs(root: ParentNode = document): void {
  for (const list of root.querySelectorAll<HTMLElement>('[role="tablist"]')) {
    const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const [next, prev] = list.getAttribute('aria-orientation') === 'vertical' ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
    const select = (tab: HTMLButtonElement, focus = false) => {
      for (const item of tabs) {
        const on = item === tab;
        item.setAttribute('aria-selected', String(on));
        item.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(item.getAttribute('aria-controls') ?? '');
        if (panel) panel.hidden = !on;
      }
      if (focus) tab.focus();
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', (event) => {
        const step = event.key === next ? 1 : event.key === prev ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        select(tabs[(index + step + tabs.length) % tabs.length], true);
      });
    });
  }
}
