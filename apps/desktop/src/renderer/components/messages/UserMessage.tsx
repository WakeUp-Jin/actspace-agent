import { FileText } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { ComposerAttachment, MessageBlock } from "@actspace/shared";
import { ResponseAnnotationPill } from "../composer/ResponseAnnotationPill";
import { sessionsApi } from "../../api/sessions";
import { localAttachmentArtifactId } from "../../session/session-attachments";
import { useOpenSessionAttachment } from "../files/open-file-fallback-context";
import { PlainButton } from "../ui/PlainButton";
import { cn } from "../ui/cn";

const USER_MESSAGE_CLASS = "message-row user-message flex flex-col items-stretch animate-[rise-in_260ms_ease_backwards]";
// 已发送的回复批注胶囊：贴在它所属的用户消息上方，右对齐。execution 变体由 TurnPrompt 放在卡片外面。
export const USER_ANNOTATIONS_ROW_CLASS = "flex justify-end pb-2";
// 只发批注、没有卡片时：胶囊独占这一行，不留和卡片之间的间距。
export const USER_ANNOTATIONS_ONLY_ROW_CLASS = "flex justify-end";
const USER_CARD_CLASS =
  "user-card w-full rounded-act-lg border border-line bg-surface px-[var(--conversation-card-padding)] py-3 text-act-base leading-relaxed text-text-main";
const USER_EXECUTION_CARD_CLASS =
  "user-card w-full px-[var(--conversation-card-padding)] py-3 text-act-base leading-relaxed text-text-main";
// 超长用户消息两态折叠（参考 Cursor）：
// - 默认折叠只露前几行 + 底部渐隐，不出滚动条，sticky 常驻顶部时遮挡最小；
// - 点击展开到更大高度、内部滚动，再点收起；拖选文字复制不触发切换。
// 短消息（未超过折叠高度）不参与，直接用展开态类渲染且无点击交互。
const USER_CONTENT_COLLAPSED_MAX_PX = 88;
const USER_CONTENT_COLLAPSED_CLASS = "max-h-[88px] overflow-hidden whitespace-pre-wrap";
const USER_CONTENT_EXPANDED_CLASS = "max-h-[min(240px,32vh)] overflow-y-auto whitespace-pre-wrap";
const USER_CONTENT_FADE_CLASS =
  "user-content-fade pointer-events-none absolute inset-x-0 bottom-0 h-9 bg-gradient-to-t from-surface to-transparent";
const USER_ATTACHMENTS_CLASS = "mt-3 flex flex-wrap items-center gap-2";
const USER_IMAGE_ATTACHMENT_CLASS =
  "relative block h-14 w-14 cursor-pointer overflow-hidden rounded-act-md border border-line bg-surface-subtle p-0 shadow-act-thumb transition-[border-color,opacity] duration-(--motion-fast) hover:border-line-strong hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-default disabled:opacity-100";
const USER_FILE_ATTACHMENT_CLASS =
  "inline-flex h-9 max-w-[240px] items-center gap-2 rounded-act-md border border-line bg-surface-subtle px-2.5 text-act-sm leading-5 font-medium text-text-main";
// 可点开的文件卡片沿用上面的外观，只补指针和 hover。
const USER_FILE_BUTTON_CLASS = "cursor-pointer hover:border-line-strong";
const USER_FILE_NAME_CLASS = "truncate";
const EMPTY_ATTACHMENTS: readonly ComposerAttachment[] = [];
function getAttachmentPreviewStyle(attachment: ComposerAttachment): CSSProperties | undefined {
  return attachment.previewUrl
    ? {
        backgroundImage: `url("${attachment.previewUrl}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : undefined;
}

// 内容有没有超过折叠高度，交给所有用户消息共用的一个 ResizeObserver 去量，挂载时不直接读 scrollHeight：
// 每一轮都是 content-visibility: auto，挂载时读布局会把所在的轮强制排版一遍，会话有多少轮就付多少次。
// 观察器在浏览器排完版之后才通知，被跳过渲染的轮不通知，滚到附近才量。
const overflowListeners = new Map<Element, (overflows: boolean) => void>();
let overflowObserver: ResizeObserver | null = null;

function observeContentOverflow(element: Element, onMeasure: (overflows: boolean) => void): () => void {
  overflowObserver ??= new ResizeObserver((entries) => {
    // scrollHeight 是内容完整高度，不受 max-height 钳制影响。
    for (const { target } of entries) overflowListeners.get(target)?.(target.scrollHeight > USER_CONTENT_COLLAPSED_MAX_PX + 2);
  });
  overflowListeners.set(element, onMeasure);
  overflowObserver.observe(element);
  return () => {
    overflowListeners.delete(element);
    overflowObserver?.unobserve(element);
    if (overflowListeners.size > 0) return;
    overflowObserver?.disconnect();
    overflowObserver = null;
  };
}

function UserMessageContent({ content }: { content: string }) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  // 超过折叠高度才启用点击展开交互和渐隐遮罩。null：还没量过。
  const [overflows, setOverflows] = useState<boolean | null>(null);

  // 内容变了重新观察：刚开始观察的元素会收到一次通知，折叠着、高度没变也能重新量。
  useLayoutEffect(() => {
    const element = contentRef.current;
    return element ? observeContentOverflow(element, setOverflows) : undefined;
  }, [content]);

  // 展开后点击卡片以外的任意位置收起（参考 Cursor），不用非得再点一次卡片。
  useEffect(() => {
    if (!expanded) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (contentRef.current?.contains(target)) return;
      setExpanded(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [expanded]);

  const collapsed = overflows === true && !expanded;
  // 还没量过时先按折叠高度排版：长消息量完只多出渐隐和点击，高度不变；短消息两种高度下看起来一样。
  const clamped = collapsed || overflows === null;

  // 点击卡片只负责展开；收起只通过点击卡片外部触发（见上方 pointerdown 监听），
  // 避免用户在展开内容里点击/选择时卡片意外合上。
  function handleExpand() {
    if (!collapsed) return;
    // 用户在拖选文字复制时不展开。
    if (window.getSelection()?.toString()) return;
    setExpanded(true);
  }

  return (
    <div className="relative">
      <div
        ref={contentRef}
        className={cn(
          clamped ? USER_CONTENT_COLLAPSED_CLASS : USER_CONTENT_EXPANDED_CLASS,
          collapsed && "cursor-pointer",
        )}
        aria-expanded={overflows ? expanded : undefined}
        onClick={handleExpand}
      >
        {content}
      </div>
      {collapsed ? <div className={USER_CONTENT_FADE_CLASS} aria-hidden="true" /> : null}
    </div>
  );
}

export function UserMessage({
  message,
  onOpenAttachmentPreview,
  variant = "standalone",
  sessionId,
}: {
  message: Extract<MessageBlock, { kind: "user" }>;
  onOpenAttachmentPreview?: (attachment: ComposerAttachment, keep?: boolean) => void;
  variant?: "standalone" | "execution";
  sessionId?: string | null;
}) {
  const attachments = message.attachments ?? EMPTY_ATTACHMENTS;
  const [previewById, setPreviewById] = useState<Record<string, string>>({});
  const openAttachment = useOpenSessionAttachment();
  const [openError, setOpenError] = useState<string | null>(null);
  const cardClass = variant === "execution" ? USER_EXECUTION_CARD_CLASS : USER_CARD_CLASS;
  const annotations = message.responseAnnotations ?? [];
  // 只发回复批注时没有文字也没有附件：standalone 不画空卡片，只留批注胶囊。
  const hasBody = Boolean(message.content) || attachments.length > 0;

  useEffect(() => {
    if (!sessionId) return;
    const pendingImages = attachments.filter((attachment) => attachment.kind === "image" && !attachment.previewUrl);
    if (pendingImages.length === 0) return;
    let active = true;
    void Promise.all(pendingImages.map(async (attachment) => {
      const result = await sessionsApi.readArtifact({ sessionId, artifactPath: attachment.path ?? attachment.id });
      return result.dataUrl ? [attachment.id, result.dataUrl] as const : null;
    })).then((entries) => {
      if (!active) return;
      setPreviewById((current) => {
        let next = current;
        for (const entry of entries) {
          if (!entry || next[entry[0]] === entry[1]) continue;
          if (next === current) next = { ...current };
          next[entry[0]] = entry[1];
        }
        return next;
      });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [attachments, sessionId]);

  return (
    <article className={USER_MESSAGE_CLASS}>
      {variant === "standalone" && annotations.length > 0 ? (
        <div className={hasBody ? USER_ANNOTATIONS_ROW_CLASS : USER_ANNOTATIONS_ONLY_ROW_CLASS}>
          <ResponseAnnotationPill annotations={annotations} variant="sent" />
        </div>
      ) : null}
      {hasBody || annotations.length === 0 ? (
        <div className={cardClass}>
          {message.content ? <UserMessageContent content={message.content} /> : null}
          {attachments.length > 0 ? (
            <div className={USER_ATTACHMENTS_CLASS} aria-label="消息附件">
              {attachments.map((attachment) => {
                if (attachment.kind === "image") {
                  const effectiveAttachment = { ...attachment, previewUrl: attachment.previewUrl ?? previewById[attachment.id] };
                  return (
                    <button
                      type="button"
                      className={USER_IMAGE_ATTACHMENT_CLASS}
                      aria-label={`预览图片 ${attachment.name}`}
                      disabled={!effectiveAttachment.previewUrl || !onOpenAttachmentPreview}
                      key={attachment.id}
                      onClick={(event) => event.detail === 2 ? onOpenAttachmentPreview?.(effectiveAttachment, true) : onOpenAttachmentPreview?.(effectiveAttachment)}
                      style={getAttachmentPreviewStyle(effectiveAttachment)}
                      title={attachment.name}
                    />
                  );
                }

                const artifactId = localAttachmentArtifactId(sessionId, attachment);
                const face = (
                  <>
                    <FileText size={16} aria-hidden="true" />
                    <span className={USER_FILE_NAME_CLASS}>{attachment.name}</span>
                  </>
                );
                if (!sessionId || !artifactId) {
                  return (
                    <div className={USER_FILE_ATTACHMENT_CLASS} aria-label={`附件 ${attachment.name}`} key={attachment.id}>
                      {face}
                    </div>
                  );
                }
                return (
                  <PlainButton
                    className={cn(USER_FILE_ATTACHMENT_CLASS, USER_FILE_BUTTON_CLASS)}
                    aria-label={`附件 ${attachment.name}`}
                    title={attachment.name}
                    key={attachment.id}
                    onClick={() => {
                      setOpenError(null);
                      void openAttachment({ sessionId, artifactId, name: attachment.name }).then((result) => {
                        if (result.ok === false && result.reason === "error") setOpenError(result.message);
                      });
                    }}
                  >
                    {face}
                  </PlainButton>
                );
              })}
            </div>
          ) : null}
          {openError ? <p role="alert" className="mt-1.5 mb-0 text-act-xs text-on-danger">{openError}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
