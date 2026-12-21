import { isComputerUseMode, type ComputerUseMode, type ComputerUseState } from "@actspace/shared";
import { useEffect, useRef, useState } from "react";
import { computerUseApi } from "../../api/computer-use";
import { eventsApi } from "../../api/events";
import { pluginsApi } from "../../api/plugins";

type Action = "select" | "pause" | "resume" | "stop";
type View = {
  sessionId: string;
  state?: ComputerUseState;
  pending?: Action;
  uncertain?: boolean;
  resumed?: boolean;
};

function controls(state?: ComputerUseState) {
  return state?.status === "selecting" || state?.status === "waiting" || state?.status === "active" || state?.status === "paused";
}

type GrantModes = Map<string, ComputerUseMode | "conflict">;

// A new renderer can recover the mode from the first live snapshot. After that only
// revocation ends the binding, even if a poll after a conflicting reply looks valid.
function checkTarget(modes: GrantModes, id: string, state: ComputerUseState) {
  if (state.status !== "waiting" && state.status !== "active" && state.status !== "paused") {
    if (state.status !== "selecting") modes.delete(id);
    else if (modes.get(id) === "conflict") throw new Error("Conflicting computer use mode");
    return;
  }
  const expected = modes.get(id);
  if (typeof state.title !== "string" || !isComputerUseMode(state.mode) || (expected && state.mode !== expected)) {
    modes.set(id, "conflict");
    throw new Error("Invalid computer use target");
  }
  // The host owns a single grant. Discard any abandoned selection attempts in other sessions.
  if (modes.size > 1 || !expected) modes.clear();
  modes.set(id, state.mode);
}

// Compare just the current grant. Neither polling cost nor the rendered state depends on chat history.
function sameState(a: ComputerUseState | undefined, b: ComputerUseState) {
  return a?.status === b.status
    && ("mode" in a ? a.mode : undefined) === ("mode" in b ? b.mode : undefined)
    && ("title" in a ? a.title : undefined) === ("title" in b ? b.title : undefined)
    && ("reason" in a ? a.reason : undefined) === ("reason" in b ? b.reason : undefined);
}

/** The host owns the grant. Only the main Composer receives a launcher. */
export function useComputerUse(eligible: boolean, sessionId?: string | null, agentRunning = false) {
  const [plugin, setPlugin] = useState<"off" | "loaded" | "stopping" | "error">("off");
  const [current, setCurrent] = useState<View>();
  const revision = useRef(0);
  const modes = useRef<GrantModes>(new Map());
  useEffect(() => {
    if (!eligible) {
      setPlugin("off");
      return;
    }
    let version = 0;
    async function refresh() {
      const request = ++version;
      try {
        const item = (await pluginsApi.list()).find(entry => entry.id === "computer-use");
        if (request === version) setPlugin(!item?.loaded ? "off" : item.enabled ? "loaded" : "stopping");
      } catch {
        if (request === version) setPlugin("error");
      }
    }
    void refresh();
    const dispose = eventsApi.settingsChanged(({ changedNamespaces }) => {
      if (changedNamespaces.includes("tools")) void refresh();
    });
    return () => { version++; dispose(); };
  }, [eligible]);

  const view = eligible && sessionId && current?.sessionId === sessionId ? current : undefined;
  useEffect(() => {
    // Composer remains mounted across sessions. A return to the previous one must do a fresh read,
    // even if the intervening session never answered, or a pending picker would remain stuck.
    if (!eligible || !sessionId) {
      revision.current++;
      setCurrent(undefined);
    } else {
      setCurrent(old => old?.sessionId === sessionId ? old : undefined);
    }
  }, [eligible, sessionId]);
  const hasSnapshot = view !== undefined;
  const monitoring = controls(view?.state) || !!view?.uncertain;
  const pending = view?.pending;
  const read = eligible && sessionId && (plugin === "loaded" || plugin === "stopping" || monitoring);
  // A running Agent can bind a target without ever opening the picker. While idle, take only the initial snapshot.
  const discover = agentRunning && plugin === "loaded";
  useEffect(() => {
    if (!read || !sessionId || pending) return;
    // Stop supersedes an outstanding read, pause, resume or macOS picker. Never apply a late reply.
    const request = ++revision.current;
    let cancelled = false;
    let timer: number;
    async function refresh(id: string) {
      try {
        const state = await computerUseApi.getState({ sessionId: id });
        if (cancelled || request !== revision.current) return;
        checkTarget(modes.current, id, state);
        setCurrent(previous => {
          const old = previous?.sessionId === id ? previous : undefined;
          if (old && !old.uncertain && !controls(old.state) && !controls(state)) return previous;
          if (old && !old.uncertain && sameState(old.state, state)) return previous;
          if (old?.uncertain && old.state?.status === "selecting" && state.status === "idle" && !state.reason) {
            return { sessionId: id, state: { status: "idle", reason: "disconnected" } };
          }
          // A busy grant in another session is only surfaced when this user asks to select.
          return { sessionId: id, state: !old && !controls(state) ? { status: "idle" } : state };
        });
        if (!controls(state) && !discover) return;
      } catch {
        if (cancelled || request !== revision.current) return;
        setCurrent(previous => previous?.sessionId === id && previous.uncertain ? previous
          : { sessionId: id, uncertain: true, state: previous?.sessionId === id ? previous.state : undefined });
      }
      timer = window.setTimeout(() => void refresh(id), 1000);
    }
    if (!hasSnapshot) void refresh(sessionId);
    else if (monitoring || discover) timer = window.setTimeout(() => void refresh(sessionId), 1000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [read, sessionId, pending, monitoring, hasSnapshot, discover]);

  async function command(...[action, target, mode]: ["select", string, ComputerUseMode] | [Exclude<Action, "select">]) {
    const id = target ?? sessionId;
    if (!id) return;
    const request = ++revision.current;
    const state = action === "select" ? { status: "selecting" } as const : view?.state;
    if (action === "select") modes.current.set(id, mode);
    setCurrent({ sessionId: id, state, pending: action });
    try {
      // Always send an explicit mode, even for the default. Older foreground-only Hosts reject this shape.
      const result = action === "select"
        ? await computerUseApi.select({ sessionId: id, mode })
        : await computerUseApi[action]({ sessionId: id });
      if (request !== revision.current) return;
      checkTarget(modes.current, id, result);
      setCurrent({ sessionId: id, state: result, resumed: action === "resume" });
    } catch {
      // A transport rejection does not confirm revocation. Retain Stop and reconcile with the host.
      if (request === revision.current) setCurrent({ sessionId: id, state, uncertain: true });
    }
  }

  return {
    view,
    monitoring,
    canSelect: eligible && plugin === "loaded" && (!sessionId || hasSnapshot) && !monitoring && !pending,
    pluginError: eligible && plugin === "error",
    command,
    dismiss: () => sessionId && setCurrent({ sessionId, state: { status: "idle" } }),
  };
}
