import type { ReactNode } from "react";

/** 设置页每个分区顶部的标题和一句说明。 */
export function SectionHead({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <header className="mb-5">
      <h2 className="text-act-xl font-semibold leading-tight tracking-tight text-text-main">{title}</h2>
      {lead ? <p className="mt-1 text-act-sm leading-relaxed text-text-muted">{lead}</p> : null}
    </header>
  );
}
