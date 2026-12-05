import { memo, useState } from "react";
import { Button } from "../../ui/Button";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { dismissSpaceKeep } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { KeepAgentDialog } from "../roster/KeepAgentDialog";
import { spaceStoreOf } from "../model/space-store-registry";
import { notifySpace } from "../toast/space-toast";
import { CARD_CLASS, EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { useArchived } from "./use-parties";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

type Subject = { readonly name: string; readonly avatar: number | null };

/** 「留下」卡（只画待处理的）：协调 Agent 问一次要不要留下这个局部 Agent。点「留下」或「不用」后事件消失，这张卡跟着没了。 */
export const KeepCard = memo(function KeepCard({ agentId, eventKey, spaceId }: { agentId: string; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const archived = useArchived(spaceId);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const subject = useSpaceSlice<Subject>(spaceId, (model) => {
    const member = model.detail?.members.find((item) => item.agentId === agentId);
    return { name: member?.name ?? "这个 Agent", avatar: member?.avatar ?? null };
  }, jsonEqual);

  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await dismissSpaceKeep(spaceId, agentId);
      // 后端的 space-changed 随后也会推来；先在界面上改掉，卡片不用等。
      spaceStoreOf(spaceId).patch((model) => {
        if (!model.detail) return model;
        const space = model.detail.space;
        return { ...model, detail: { ...model.detail, space: {
          ...space,
          keepSuggested: (space.keepSuggested ?? []).filter((id) => id !== agentId),
          keepDismissed: [...new Set([...(space.keepDismissed ?? []), agentId])],
        } } };
      });
    } catch (error) {
      notifySpace(describeFailure(error));
    } finally {
      setBusy(false);
    }
  };
  const kept = () => {
    spaceStoreOf(spaceId).patch((model) => {
      if (!model.detail) return model;
      const space = model.detail.space;
      return { ...model, detail: { ...model.detail,
        space: { ...space, keepSuggested: (space.keepSuggested ?? []).filter((id) => id !== agentId) },
        members: model.detail.members.map((member) => (member.agentId === agentId ? { ...member, local: false } : member)),
      } };
    });
  };

  return (
    <EventShell eventKey={eventKey} lit={lit} label="留下" className={`${CARD_CLASS} flex items-center gap-3 p-3`}>
      <AgentAvatar id={agentId} avatar={subject.avatar} size={40} />
      <div className="min-w-0 flex-1 text-act-sm leading-relaxed text-text-main">
        <b className="font-semibold">{subject.name}</b> 这一件做完了，要不要留下它？
        <small className="block text-act-xs text-text-faint">留下后进名册，别的 Space 和一对一对话里都能找它。</small>
      </div>
      {archived ? null : (
        <div className="flex shrink-0 gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => void dismiss()} disabled={busy}>不用</Button>
          <Button variant="primary" size="sm" onClick={() => setDialog(true)} disabled={busy}>留下</Button>
        </div>
      )}
      {dialog ? (
        <KeepAgentDialog
          agent={{ id: agentId, name: subject.name, avatar: subject.avatar ?? 1 }}
          source="space"
          onClose={() => setDialog(false)}
          onKept={kept}
        />
      ) : null}
    </EventShell>
  );
});
