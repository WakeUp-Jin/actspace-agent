import type { ReactNode } from "react";

const ROW_CLASS = "grid min-h-7 grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 max-[600px]:grid-cols-1";
const LABEL_CLASS = "text-act-xs text-text-faint";

/**
 * 「Agent 服务器」里的一行字段：左边 80px 的小标签，右边是控件，窄屏下标签在上。
 * 输入框传 `input`，整行是一个 label，点标签就聚焦；下拉和单选组自己带可读名称。
 */
export function HostField({ label, input = false, children }: { label: string; input?: boolean; children: ReactNode }) {
  const Row = input ? "label" : "div";
  return (
    <Row className={ROW_CLASS}>
      <span className={LABEL_CLASS}>{label}</span>
      <span className="block min-w-0">{children}</span>
    </Row>
  );
}

/** 副行里几段信息之间的间隔点。 */
export function Sep() {
  return <span aria-hidden="true">·</span>;
}
