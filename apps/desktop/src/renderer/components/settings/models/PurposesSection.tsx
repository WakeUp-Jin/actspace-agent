import { useEffect, useRef, useState } from "react";
import type { ModelConnectionsView, PurposeBinding, PurposeId } from "@actspace/shared";
import { modelConnectionsApi } from "../../../api/model-connections";
import { SettingGroup, SettingRow } from "../SettingsPrimitives";
import { PURPOSES } from "./model-view";
import { PurposePicker } from "./PurposePicker";
import { useModelsPage } from "./ModelsPage";

const FLASH_MS = 1600;

/** 用途表：每类任务用哪个模型、默认思考档位。`focusPurpose` 是别的页跳进来要定位的用途：滚到可见并短暂高亮。 */
export function PurposesSection({
  view,
  focusPurpose = null,
  onFocusHandled,
}: {
  view: ModelConnectionsView;
  focusPurpose?: string | null;
  onFocusHandled?: () => void;
}) {
  const { controller, go } = useModelsPage();
  const [flashing, setFlashing] = useState<string | null>(null);
  const handled = useRef(onFocusHandled);
  handled.current = onFocusHandled;
  useEffect(() => {
    if (!focusPurpose) return;
    const row = document.getElementById(`purpose-${focusPurpose}`);
    row?.scrollIntoView?.({ block: "center" });
    row?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    setFlashing(focusPurpose);
    handled.current?.();
  }, [focusPurpose]);
  // 高亮的计时单独管：上面清掉 focusPurpose 时不能连带取消它。
  useEffect(() => {
    if (!flashing) return;
    const timer = window.setTimeout(() => setFlashing(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flashing]);
  const update = (purpose: PurposeId, binding: PurposeBinding) =>
    void controller.run(() => modelConnectionsApi.updatePurposes({ [purpose]: binding }));
  const goToModel = (key: string) => {
    const connection = view.connections.find((item) => item.models.some((model) => model.key === key));
    if (connection) go({ name: "detail", connectionId: connection.connectionId, expand: key });
  };
  return (
    <SettingGroup title="用途" headingLevel={3}>
      {PURPOSES.map((purpose) => (
        <div
          key={purpose.id}
          id={`purpose-${purpose.id}`}
          className={flashing === purpose.id ? "animate-[settings-row-flash_1.6s_ease-out] motion-reduce:animate-none" : undefined}
        >
        <SettingRow
          tight
          title={purpose.label}
          description={purpose.description}
          control={(
            <PurposePicker
              purpose={purpose}
              connections={view.connections}
              binding={view.purposes[purpose.id]}
              onChange={(binding) => update(purpose.id, binding)}
              onGoToModel={goToModel}
            />
          )}
        />
        </div>
      ))}
    </SettingGroup>
  );
}
