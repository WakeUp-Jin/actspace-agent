import { useEffect, useState } from "react";
import type { AgentModelRef, SpaceDetail } from "@actspace/shared";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import { updateSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { SegmentedControl } from "../../settings/SettingsPrimitives";
import { permissionModeLabel } from "../../workbench/PermissionModeControl";
import { AgentModelSelect } from "../dialogs/AgentModelSelect";
import { WorkDirPicker } from "../dialogs/WorkDirPicker";
import { FieldInput, FieldTextarea, FormError, FormField } from "../roster/FormField";
import { notifySpace } from "../toast/space-toast";
import { SectionHead } from "./SectionHead";
import { useBlurSave } from "./use-blur-save";

// 选项顺序按「尽量放开」排：替我审批是默认，完全权限次之，自动（每步都问）放最后。名字和输入区权限菜单一致。
const MEMBER_PERMISSION_OPTIONS = (["auto-review", "full-access", "default"] as const satisfies readonly PermissionMode[])
  .map((value) => ({ value, label: permissionModeLabel(value) }));

/** 设置 › 基本（规范第 11 节）：每一项失焦自动保存，没有「保存」按钮。 */
export function BasicSection({ detail }: { detail: SpaceDetail }) {
  const { space, coordinator } = detail;
  const spaceId = space.id;

  const name = useBlurSave({
    saved: space.name,
    save: (next) => updateSpace(spaceId, { name: next }),
    normalize: (text) => text.trim(),
    validate: (next) => (next === "" ? "名字不能空" : null),
  });
  const instructions = useBlurSave({
    saved: space.instructions,
    save: (next) => updateSpace(spaceId, { instructions: next }),
  });

  const [workDirError, setWorkDirError] = useState<string | null>(null);
  const changeWorkDir = (next: string | null) => {
    setWorkDirError(null);
    updateSpace(spaceId, { workDir: next }).then(
      () => notifySpace("已保存"),
      (failure: unknown) => setWorkDirError(describeFailure(failure, "保存失败，请稍后重试。")),
    );
  };

  const [model, setModel] = useState<AgentModelRef | null>(coordinator.model);
  const [modelError, setModelError] = useState<string | null>(null);
  useEffect(() => { setModel(coordinator.model); }, [coordinator.model]);
  const changeModel = (next: AgentModelRef | null) => {
    const previous = model;
    setModel(next);
    setModelError(null);
    updateSpace(spaceId, { coordinatorModel: next }).then(
      () => notifySpace("已保存"),
      (failure: unknown) => { setModel(previous); setModelError(describeFailure(failure, "保存失败，请稍后重试。")); },
    );
  };

  // 缺字段表示还没升级过，按「替我审批」显示。选中即保存，乐观更新，失败回滚。
  const savedPermission: PermissionMode = space.memberPermission ?? "auto-review";
  const [permission, setPermission] = useState<PermissionMode>(savedPermission);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  useEffect(() => { setPermission(savedPermission); }, [savedPermission]);
  const changePermission = (next: PermissionMode) => {
    if (next === permission) return;
    const previous = permission;
    setPermission(next);
    setPermissionError(null);
    updateSpace(spaceId, { memberPermission: next }).then(
      () => notifySpace("已保存"),
      (failure: unknown) => { setPermission(previous); setPermissionError(describeFailure(failure, "保存失败，请稍后重试。")); },
    );
  };

  return (
    <section aria-label="基本">
      <SectionHead title="基本" lead="改完自动保存。" />
      <div className="flex max-w-[560px] flex-col gap-5">
        <FormField label="名字" htmlFor="space-set-name">
          <FieldInput id="space-set-name" value={name.value} maxLength={60} onChange={(event) => name.onChange(event.target.value)} onBlur={name.onBlur} />
          <FormError message={name.error} />
        </FormField>
        <FormField label={<>工作目录 <small className="font-normal text-text-faint">协调 Agent 和成员都在这里干活</small></>} htmlFor="space-set-workdir">
          <WorkDirPicker id="space-set-workdir" value={space.workDir ?? null} onChange={changeWorkDir} />
          <FormError message={workDirError} />
        </FormField>
        <FormField label="协调 Agent 的模型" hint="成员各自用自己的模型。">
          <AgentModelSelect value={model} onChange={changeModel} ariaLabel="协调 Agent 的模型" />
          <FormError message={modelError} />
        </FormField>
        <FormField label="成员权限" hint="新加的成员照这里来；改了它，所有成员和协调 Agent 一起改。">
          <div><SegmentedControl value={permission} options={MEMBER_PERMISSION_OPTIONS} onChange={changePermission} ariaLabel="成员权限" /></div>
          <FormError message={permissionError} />
        </FormField>
        <FormField label="说明" htmlFor="space-set-instructions" hint="每个成员开工前都会读这一段。">
          <FieldTextarea id="space-set-instructions" rows={8} value={instructions.value} placeholder="例如：改价格表结构前，先问我。" onChange={(event) => instructions.onChange(event.target.value)} onBlur={instructions.onBlur} />
          <FormError message={instructions.error} />
        </FormField>
      </div>
    </section>
  );
}
