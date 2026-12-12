import { useCallback, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import type { SpaceDetail, SpaceMemberView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { AddMemberDialog } from "../dialogs/AddMemberDialog";
import { RemoveMemberDialog } from "../dialogs/RemoveMemberDialog";
import { MemberRow } from "./MemberRow";
import { SectionHead } from "./SectionHead";

/** 设置 › 成员（规范 11）：改的是 Agent 本身的模型；移出同第 10.3 节。 */
export function MembersSection({ detail }: { detail: SpaceDetail }) {
  const spaceId = detail.space.id;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<SpaceMemberView | null>(null);
  const memberAgentIds = useMemo(() => detail.members.map((member) => member.agentId), [detail.members]);
  const remove = useCallback((member: SpaceMemberView) => setRemoving(member), []);

  return (
    <section aria-label="成员">
      <SectionHead title="成员" lead="改的是这个 Agent 的模型，所有地方都生效。" />
      {detail.members.length === 0 ? (
        <p className="rounded-act-group border border-line bg-surface px-4 py-3.5 text-act-sm text-text-muted">这个 Space 还没有成员。从名册里加，或者让协调 Agent 去拉。</p>
      ) : (
        <ul className="divide-y divide-line/60 overflow-hidden rounded-act-group border border-line bg-surface">
          {detail.members.map((member) => <MemberRow key={member.agentId} member={member} spaceId={spaceId} onRemove={remove} />)}
        </ul>
      )}
      <div className="mt-4">
        <Button variant="secondary" size="md" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" />加成员</Button>
      </div>
      <AddMemberDialog open={adding} onOpenChange={setAdding} spaceId={spaceId} memberAgentIds={memberAgentIds} />
      {removing ? <RemoveMemberDialog open onOpenChange={(open) => { if (!open) setRemoving(null); }} spaceId={spaceId} member={removing} /> : null}
    </section>
  );
}
