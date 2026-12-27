import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelSelectionId, UsableModelView } from "@actspace/shared";
import { eventsApi } from "../api/events";
import { modelsApi } from "../api/models";
import { settingsApi } from "../api/settings";
import { chatModelDefaults } from "../model-selection";

/** 与「模型 › 默认模型」读取同一份绑定。旧 settings.get 无法表示连接级模型编号。 */
export function useChatModels() {
  const [catalog, setCatalog] = useState<{ defaultModelId?: ModelSelectionId; models: UsableModelView[]; rawModels: UsableModelView[] }>({
    models: [], rawModels: [],
  });
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const [snapshot, usable] = await Promise.all([settingsApi.getV4(), modelsApi.listUsable({ purpose: "chat" })]);
      if (request !== revision.current) return;
      setCatalog({ ...chatModelDefaults(snapshot.settings.models.taskBindings, usable.models), rawModels: usable.models });
    } catch (error) {
      if (request === revision.current) console.error("Failed to load chat models", error);
    }
  }, []);
  useEffect(() => {
    const unsubscribe = eventsApi.settingsChanged(({ changedNamespaces }) => {
      if (changedNamespaces.includes("models")) void refresh();
    });
    void refresh();
    return () => {
      ++revision.current;
      unsubscribe();
    };
  }, [refresh]);
  return { ...catalog, refresh };
}
