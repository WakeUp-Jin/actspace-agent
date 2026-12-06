import { useState } from "react";
import type { SpaceDetail } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { SettingGroup, SettingRow } from "../../settings/SettingsPrimitives";
import { ArchiveSpaceDialog } from "../dialogs/ArchiveSpaceDialog";
import { DeleteSpaceDialog } from "../dialogs/DeleteSpaceDialog";
import { SectionHead } from "./SectionHead";

/** 删除这一行的说明：交付的文件在工作目录里，删 Space 不会删它们，所以只写局部 Agent。 */
export function deleteDescription(localAgents: number): string {
  return localAgents > 0 ? `${localAgents} 个只在这里的 Agent 会一起消失。` : "删除后找不回来。";
}

/** 设置 › 归档与删除（规范 11、12）：两个确认框都是 W1 的对话框。 */
export function DangerSection({ detail }: { detail: SpaceDetail }) {
  const { space, members } = detail;
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const localAgents = members.filter((member) => member.local).length;

  return (
    <section aria-label="归档与删除">
      <SectionHead title="归档与删除" lead="归档能取回，删除不能。" />
      <SettingGroup>
        <SettingRow
          title="归档这个 Space"
          description="变成只读，放进「设置 › 归档」，之后能取回。"
          control={<Button variant="secondary" size="sm" onClick={() => setArchiving(true)}>归档…</Button>}
        />
        <SettingRow
          title="删除这个 Space"
          description={deleteDescription(localAgents)}
          control={<Button variant="danger" size="sm" onClick={() => setDeleting(true)}>删除…</Button>}
        />
      </SettingGroup>
      <ArchiveSpaceDialog open={archiving} onOpenChange={setArchiving} spaceId={space.id} spaceName={space.name} />
      <DeleteSpaceDialog open={deleting} onOpenChange={setDeleting} spaceId={space.id} spaceName={space.name} />
    </section>
  );
}
