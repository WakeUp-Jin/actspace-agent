import { Pressable } from "../../ui/Pressable";
import { STATUS_WORD, type ListRow } from "./list-model";

/** 会话行：第一行标题 + 时间；第二行状态点 + 状态词 + 一句摘要。等你审批的行浅琥珀底，已完成（未读）的行左侧有墨点、标题加粗。 */
export function SessionRow({ row, selected, onOpen }: { readonly row: ListRow; readonly selected: boolean; readonly onOpen: () => void }) {
  const { status } = row;
  return (
    <Pressable className="sess-row" data-status={status} data-selected={selected || undefined} aria-current={selected || undefined} onClick={onOpen}>
      {status === "unread" ? <span aria-hidden className="sess-unread-dot" /> : null}
      <span className="flex items-baseline gap-3">
        <span className="sess-title">{row.title}</span>
        <span className="sess-time">{row.time}</span>
      </span>
      <span className="sess-sub">
        {status === "running" ? <span aria-hidden className="spinner" /> : <span aria-hidden className="status-dot" data-tone={status === "idle" ? undefined : status} />}
        <span className="sess-word" data-tone={status}>{STATUS_WORD[status]}</span>
        <span className="sess-snippet">{row.snippet}</span>
      </span>
    </Pressable>
  );
}
