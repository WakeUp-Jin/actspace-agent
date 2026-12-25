/** 来往行里代表 Agent 的 ActSpace logo 线条图标（所有 Agent 同一个，靠名字分辨）。坐标按线宽为 1 缩放，用 SVG 默认线宽。 */
export function ActSpaceMark() {
  return (
    <svg viewBox="0 0 15 9.25" width="22" height="14" className="shrink-0" aria-hidden="true" data-actspace-mark>
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.75 4.75C3.8 3.75 4.6 2.7 5.8 1.6C6.75 0.8 7.625 0.5 8.625 0.5C9.55 0.5 9.95 0.85 10.375 1.55C10.875 2.375 11.5 2.775 11.875 3.45C12.325 4.2 12.3 5.1 11.825 5.9C11.525 6.4 11.1 6.85 10.5 7.2" />
        <path d="M4 1.8C2.375 1.7 0.8 1.95 0.8 3C0.8 4.75 4.25 6.95 8.375 8.05C11.75 8.9 14.2 8.7 14.2 7.5C14.2 6.8 13.7 6.15 13.1 5.55" />
      </g>
      <path fill="currentColor" d="M7.475 3.85a0.575 0.575 0 0 1 1.15 0v0.6a0.575 0.575 0 0 1 -1.15 0zM9.625 3.8a0.575 0.575 0 0 1 1.15 0v0.6a0.575 0.575 0 0 1 -1.15 0z" />
    </svg>
  );
}
