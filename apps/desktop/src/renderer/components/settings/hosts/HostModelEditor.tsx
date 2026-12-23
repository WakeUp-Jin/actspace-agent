import { useEffect, useState } from "react";
import type { HostConnection } from "@actspace/shared/host-protocol";
import type { HostModelFailure, HostModelSourceView, RemoteHandView } from "@actspace/shared";
import { hostsApi } from "../../../api/hosts";
import { defaultModelName, useHostDirectory, type HostDirectorySnapshot } from "../../../target/host-directory";
import { Button } from "../../ui/Button";
import { HostModelSourcePicker } from "./HostModelSourcePicker";
import { HostModelSteps } from "./HostModelSteps";
import { draftToSource, initialDraft, type ModelDraft } from "./host-model-draft";
import type { useHostModelChange } from "./use-host-model-change";
import { cn } from "../../ui/cn";

const selectDescriptions = (snapshot: HostDirectorySnapshot) => snapshot.descriptions;

export type HostModelChange = ReturnType<typeof useHostModelChange>;

/** 失败的文字（设计第 6 节）；服务器和网络的原文不往外带，只有校验没过时写服务器给的原因。 */
export function failureText(failure: HostModelFailure | undefined, manual: boolean): string {
  if (manual) return "配置已写入，需要在服务器上手动重启。";
  switch (failure?.code) {
    case "busy": return "服务器上有任务在运行，空闲后再试。";
    case "rejected": return `服务器拒绝了这个配置：${failure.message ?? ""}`;
    case "not-reconnected": return "服务器没有重新连上。";
    default: return failure?.message ?? "写入失败，请重试。";
  }
}

/**
 * 服务器行下面展开的编辑区：选来源 → 三步进度 → 失败或移除确认。
 * 草稿放在这里，「返回修改」回来时填的内容还在。
 */
export function HostModelEditor({ host, view, change }: { host: HostConnection; view: RemoteHandView | undefined; change: HostModelChange }) {
  const [sources, setSources] = useState<HostModelSourceView[] | null>(null);
  const [draft, setDraft] = useState<ModelDraft | null>(null);
  useEffect(() => {
    let alive = true;
    void hostsApi.modelSources().catch(() => [] as HostModelSourceView[]).then((list: HostModelSourceView[]) => {
      if (!alive) return;
      setSources(list); setDraft(initialDraft(list));
    });
    return () => { alive = false; };
  }, []);

  const hasModel = view?.role === "agent";
  // 移除的目标是服务当前的默认绑定（host.describe 的 defaultModel），不是手视图列表的第一项；没读到就不写名字。
  const modelName = defaultModelName(useHostDirectory(selectDescriptions)[host.hostId]);
  const { phase, progress, failure } = change;
  const source = draft && sources ? draftToSource(draft, sources) : null;

  return (
    <div className="mx-4 mb-3 space-y-3 rounded-act-md bg-surface-subtle p-3" role="region" aria-label={`${host.name} 的模型`}>
      {phase === "edit" && sources && draft ? (
        <>
          <HostModelSourcePicker sources={sources} draft={draft} disabled={false} onDraft={setDraft} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={source === null} onClick={() => { void change.apply(source); }}>{hasModel ? "更换" : "应用"}</Button>
            <Button variant="secondary" onClick={change.close}>取消</Button>
            {hasModel ? <Button variant="ghost" className="ml-auto" onClick={change.askRemove}>移除模型</Button> : null}
          </div>
        </>
      ) : null}
      {phase === "confirmRemove" ? (
        <>
          <p role="alert" className="rounded-act-md bg-danger-soft px-3 py-2 text-act-sm text-on-danger">移除{modelName ? ` ${modelName}` : "默认模型"}，{host.name} 回到「手」。只清除默认绑定，模型连接和凭据保留。</p>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={change.cancelRemove}>取消</Button>
            <Button variant="danger-solid" onClick={() => { void change.apply(null); }}>移除</Button>
          </div>
        </>
      ) : null}
      {phase === "applying" || phase === "failed" || phase === "manual" ? (
        <>
          <HostModelSteps progress={progress} tickMs={change.tickMs} />
          {phase !== "applying" ? <p role={phase === "failed" ? "alert" : "status"} className={cn("rounded-act-md px-3 py-2 text-act-sm", phase === "failed" ? "bg-danger-soft text-on-danger" : "bg-surface text-text-muted")}>{failureText(failure, phase === "manual")}</p> : null}
          {phase === "failed" ? (
            <div className="flex items-center gap-2">
              {failure?.code === "not-reconnected" ? <Button variant="primary" onClick={() => { void change.reconnect(); }}>重新连接</Button> : null}
              {failure?.code === "busy" || failure?.code === "error" ? <Button variant="primary" onClick={change.retry}>重试</Button> : null}
              {failure?.code !== "not-reconnected" ? <Button variant="secondary" onClick={change.toEdit}>返回修改</Button> : null}
            </div>
          ) : null}
          {phase === "manual" ? <div className="flex items-center gap-2"><Button variant="primary" onClick={change.finish}>完成</Button></div> : null}
        </>
      ) : null}
    </div>
  );
}
