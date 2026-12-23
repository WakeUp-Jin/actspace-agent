import { ChevronRight } from "lucide-react";
import type { SourceDefinition } from "@actspace/shared";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { SectionHead } from "./SectionHead";
import { sourceBlurbOf, sourceIconOf, type SourceDefinitions } from "./source-meta";
import { PlainButton } from "../../ui/PlainButton";
import { FeishuMark } from "../avatar/FeishuMark";
import { cn } from "../../ui/cn";

/** 来源图标块（订阅列表和选来源共用）。 */
export function SourceIconTile({ kind, size = "md" }: { kind: string; size?: "sm" | "md" }) {
  const Icon = sourceIconOf(kind);
  return (
    <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-act-md bg-surface-subtle text-text-main", size === "md" ? "size-[30px]" : "size-7")}>
      {/* 彩色品牌标志（飞书）比线条图标略大，看着才一样重。 */}
      <Icon size={Icon === FeishuMark ? 18 : 16} />
    </span>
  );
}

/** 新建订阅的第一步：选来源（规范 11.1）。每个来源一张卡：来源名加一句话。 */
export function SourcePicker({ definitions, onPick, onBack }: {
  definitions: SourceDefinitions;
  onPick: (source: SourceDefinition) => void;
  onBack: () => void;
}) {
  return (
    <section aria-label="选来源">
      <nav aria-label="位置" className="mb-3 flex items-center gap-1 text-act-xs text-text-muted">
        <PlainButton type="button" className="rounded-act-xs outline-none hover:text-text-main focus-visible:ring-2 focus-visible:ring-focus-ring/30" onClick={onBack}>订阅</PlainButton>
        <ChevronRight size={12} aria-hidden="true" />
        <span className="text-text-main">选来源</span>
      </nav>
      <SectionHead title="新建订阅" />
      {definitions.status === "loading" ? <LoadingNote /> : null}
      {definitions.status === "error" ? <LoadFailure message={definitions.message} onRetry={definitions.retry} /> : null}
      {definitions.status === "ready" ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
          {/* 飞书、邮件、GitHub 是渠道，在全局设置里接入（V1-07）；这里只建没有账号的定时和 Webhook。 */}
          {definitions.sources.filter((source) => source.configSchema.account.length === 0).map((source) => (
            <PlainButton
              key={source.kind}
              type="button"
              onClick={() => onPick(source)}
              className="flex flex-col items-start gap-2 rounded-act-lg border border-line bg-surface p-3 text-left transition-[border-color,transform,box-shadow] duration-(--motion-fast) hover:border-line-strong motion-safe:hover:-translate-y-px"
            >
              <SourceIconTile kind={source.kind} />
              <span className="text-act-sm font-semibold text-text-main">{source.displayName}</span>
              <span className="text-act-xs text-text-muted">{sourceBlurbOf(source)}</span>
            </PlainButton>
          ))}
        </div>
      ) : null}
    </section>
  );
}
