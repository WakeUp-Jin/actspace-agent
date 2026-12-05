import { useState } from "react";
import type { SpaceDetail } from "@actspace/shared";
import { previewDeleteSpace } from "../../../api/spaces";
import { useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { SettingGroup, SettingRow } from "../../settings/SettingsPrimitives";
import { ArchiveSpaceDialog } from "../dialogs/ArchiveSpaceDialog";
import { DeleteSpaceDialog } from "../dialogs/DeleteSpaceDialog";
import { SectionHead } from "./SectionHead";

/** 删除这一行的说明：有局部 Agent 才写 Agent 数；预览没读到时只写能确定的部分。 */
export function deleteDescription(localAgents: number, libraryFiles: number | null): string {
  const files = libraryFiles === null ? null : `${libraryFiles} 个库文件`;
  if (localAgents > 0) return files ? `${localAgents} 个只在这里的 Agent 和 ${files}会一起消失。` : `${localAgents} 个只在这里的 Agent 和库里的文件会一起消失。`;
  return files ? `${files}会一起消失。` : "库里的文件会一起消失。";
}

/** 设置 › 归档与删除（规范 11、12）：两个确认框都是 W1 的对话框。 */
export function DangerSection({ detail }: { detail: SpaceDetail }) {
  const { space, members } = detail;
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // 进入这个分区时请求一次预览，用来写「多少个库文件」。
  const { state } = useAsyncLoad(() => previewDeleteSpace(space.id), [space.id]);
  const localAgents = members.filter((member) => member.local).length;
  const files = state.status === "ready" ? state.value.libraryFileCount : null;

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
          description={deleteDescription(localAgents, files)}
          control={<Button variant="danger" size="sm" onClick={() => setDeleting(true)}>删除…</Button>}
        />
      </SettingGroup>
      <ArchiveSpaceDialog open={archiving} onOpenChange={setArchiving} spaceId={space.id} spaceName={space.name} />
      <DeleteSpaceDialog open={deleting} onOpenChange={setDeleting} spaceId={space.id} spaceName={space.name} />
    </section>
  );
}
