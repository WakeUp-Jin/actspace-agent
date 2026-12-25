import type { ComposerAttachment } from "@actspace/shared";
import type { RightPanelTab } from "../right-panel/RightPanelContext";

/** 图片附件（已发出的，或还在输入框里的）在右栏预览；没有预览地址的不动。 */
export function openAttachmentPreview(openTab: (tab: RightPanelTab) => void, attachment: ComposerAttachment): void {
  if (!attachment.previewUrl) return;
  openTab({ id: `composer-attachment:${attachment.id}`, kind: "image", title: attachment.name, src: attachment.previewUrl });
}
