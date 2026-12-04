import { useState } from "react";
import { Button } from "../ui/Button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/Dialog";
import { FieldInput, FormField } from "../space/roster/FormField";

/** 批准一个会长出新 Agent 的修改时的「给新 Agent 起名」（界面规范第 15 节）。名字空时「批准」置灰。 */
export function EvolutionNameDialog({ defaultName, description, onCancel, onConfirm }: {
  defaultName: string;
  description?: string;
  onCancel: () => void;
  onConfirm: (name: string) => void;
}) {
  const [name, setName] = useState(defaultName);
  const trimmed = name.trim();
  const confirm = () => { if (trimmed) onConfirm(trimmed); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">给新 Agent 起名</DialogTitle>
        <DialogDescription className="mt-2 text-act-xs leading-relaxed text-text-muted">{description ? (/[。！？.!?]$/.test(description.trim()) ? description.trim() : `${description.trim()}。`) : ""}批准后它直接进名册。</DialogDescription>
        <DialogBody className="mt-4">
          <FormField label="名字" required htmlFor="evolution-agent-name">
            <FieldInput
              id="evolution-agent-name"
              value={name}
              maxLength={60}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); confirm(); } }}
            />
          </FormField>
        </DialogBody>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" onClick={onCancel}>取消</Button>
          <Button variant="primary" size="md" disabled={!trimmed} onClick={confirm}>批准</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
