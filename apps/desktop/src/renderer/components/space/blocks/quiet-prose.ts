/** 次要的文字（展开的来往正文、协调 Agent 的过程文字）：盖掉回复正文的字号和颜色，跟工具行一样小、淡。 */
export const QUIET_PROSE_CLASS = "[&_.markdown-prose]:text-act-sm [&_.markdown-prose]:leading-relaxed [&_.markdown-prose]:text-text-muted";
/** 同上，只对一串过程行里的文字生效。写全类名，Tailwind 才扫得到。 */
export const NARRATION_PROSE_CLASS = "[&_[data-flow-kind=prose]_.markdown-prose]:text-act-sm [&_[data-flow-kind=prose]_.markdown-prose]:leading-relaxed [&_[data-flow-kind=prose]_.markdown-prose]:text-text-muted";
