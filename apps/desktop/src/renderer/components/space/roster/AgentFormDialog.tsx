import { useEffect, useState } from "react";
import { AGENT_AVATAR_COUNT, type AgentRecord, type UsableModelView } from "@actspace/shared";
import { createAgent, updateAgent } from "../../../api/agents";
import { modelsApi } from "../../../api/models";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { isImeKey, keepOpenDuringComposition } from "../../ui/ime";
import { PlainButton } from "../../ui/PlainButton";
import { Select } from "../../ui/Select";
import { cn } from "../../ui/cn";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { modelSelectOptions, refToValue, valueToRef } from "./agent-model-options";
import { FieldInput, FieldTextarea, FormError, FormField } from "./FormField";

/** 新建 / 编辑 Agent（界面规范第 13 节）。字段只有四个：名字、说明、头像、模型；新建的用底座配置起步。 */
/** 表单里能选的头像序号（界面规范：21 选 1，7 列 3 行）。 */
export const AVATAR_CHOICES: readonly number[] = Array.from({ length: AGENT_AVATAR_COUNT }, (_, index) => index + 1);

export function AgentFormDialog({ agent, nextAvatar, onClose, onSaved, notify }: {
  /** 有就是编辑，没有就是新建。 */
  agent?: AgentRecord;
  /** 新建时默认选哪个头像（名册里用得最少的号，一样少取小号）。 */
  nextAvatar?: number;
  onClose: () => void;
  onSaved: (agent: AgentRecord, created: boolean) => void;
  notify: (text: string) => void;
}) {
  const [name, setName] = useState(agent?.name ?? "");
  const [description, setDescription] = useState(agent?.description ?? "");
  const [avatar, setAvatar] = useState(agent?.avatar && agent.avatar > 0 ? agent.avatar : nextAvatar ?? 1);
  const [modelValue, setModelValue] = useState(refToValue(agent?.model ?? null));
  const [models, setModels] = useState<readonly UsableModelView[] | null>(null);
  const [modelsFailure, setModelsFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    modelsApi.listUsable({ purpose: "chat" }).then(
      (result: { models: UsableModelView[] }) => { if (alive) setModels(result.models); },
      (failure: unknown) => { if (alive) setModelsFailure(describeFailure(failure)); },
    );
    return () => { alive = false; };
  }, []);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) { notify("先给它起个名字"); return; }
    setPending(true);
    setError(null);
    try {
      const model = valueToRef(modelValue, agent?.model ?? null);
      const saved = agent
        ? await updateAgent(agent.id, { name: trimmed, description: description.trim(), avatar, model })
        : await createAgent({ name: trimmed, description: description.trim(), avatar, model });
      notify(agent ? "已保存" : `「${saved.name}」进名册了`);
      onSaved(saved, !agent);
    } catch (failure) {
      setError(describeFailure(failure, "保存失败，请稍后重试。"));
      setPending(false);
    }
  };

  const title = agent ? "编辑 Agent" : "新建 Agent";
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent size="md" closeOnOutsideClick={false} className="p-5" onEscapeKeyDown={keepOpenDuringComposition} onKeyDown={(event) => {
        if (isImeKey(event.nativeEvent)) return;
        if (event.key === "Enter" && !event.shiftKey && !pending && (event.target as HTMLElement).tagName === "INPUT") { event.preventDefault(); void save(); }
      }}>
        <DialogTitle className="text-act-lg font-semibold text-text-main">{title}</DialogTitle>
        <DialogBody className="mt-4 flex flex-col gap-4">
          <FormField label="名字" required htmlFor="agent-form-name">
            <FieldInput id="agent-form-name" value={name} maxLength={40} autoFocus placeholder="例如：发布助手" onChange={(event) => setName(event.target.value)} />
          </FormField>
          <FormField label="说明" htmlFor="agent-form-description">
            <FieldTextarea id="agent-form-description" rows={2} value={description} placeholder="例如：写发布公告" onChange={(event) => setDescription(event.target.value)} />
          </FormField>
          <FormField label="头像">
            <div role="radiogroup" aria-label="头像" className="grid grid-cols-7 gap-2">
              {AVATAR_CHOICES.map((choice) => (
                <PlainButton
                  key={choice}
                  role="radio"
                  aria-checked={avatar === choice}
                  aria-label={`头像 ${choice}`}
                  onClick={() => setAvatar(choice)}
                  className={cn("rounded-act-md border-[1.5px] p-0.75 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-focus-ring/30", avatar === choice ? "border-text-main" : "border-transparent hover:border-line-strong")}
                >
                  <AgentAvatar id={`choice-${choice}`} avatar={choice} size={40} />
                </PlainButton>
              ))}
            </div>
          </FormField>
          <FormField label="模型" hint={modelsFailure ? `模型列表读取失败：${modelsFailure}。先保持现在的选择，之后再改。` : undefined}>
            <Select
              value={modelValue}
              onValueChange={setModelValue}
              options={modelSelectOptions(models ?? [], agent?.model ?? null)}
              ariaLabel="模型"
              disabled={models === null && modelsFailure === null}
              className="w-full"
              placeholder={models === null ? "加载中…" : undefined}
            />
          </FormField>
          <FormError message={error} />
        </DialogBody>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" onClick={onClose} disabled={pending}>取消</Button>
          <Button variant="primary" size="md" onClick={() => void save()} busy={pending} disabled={pending}>{agent ? "保存" : "建好"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
