import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useEffect } from "react";
import { create } from "zustand";
import { isElectron } from "../../env";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { useDelegatedUnderParent, useQuietThreadShells } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { currentTask, taskProjects } from "./taskNavigation.logic";

const STORAGE_KEY = "copse:task-mode";
const VISITS_KEY = "copse:task-visits";
const Keys = Schema.Array(Schema.String);
const EMPTY: readonly string[] = [];

export function useTaskMode() {
  return useLocalStorage(STORAGE_KEY, isElectron, Schema.Boolean);
}
export function useTaskVisits() {
  return useLocalStorage(VISITS_KEY, EMPTY, Keys)[0];
}

// Focus belongs to the current window and follows its active chat. Never leave
// other chats inaccessible after relaunch.
export const useTaskFocus = create<{ focused: boolean; setFocused: (focused: boolean) => void }>(
  (set) => ({
    focused: false,
    setFocused: (focused) => set({ focused }),
  }),
);

export function useTaskNavigation(threadRef: ScopedThreadRef) {
  const [enabled] = useTaskMode();
  const { focused, setFocused } = useTaskFocus();
  const shells = useQuietThreadShells();
  const excluded = useUiStateStore((s) => s.sidebarExcludedEnvironmentIds);
  const threads = enabled ? shells.filter((t) => !excluded.includes(t.environmentId)) : [];
  const delegatedUnderParent = useDelegatedUnderParent();
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  const key = scopedThreadKey(threadRef);
  const roots = filterVisibleThreadListThreads(threads, { delegatedUnderParent }).filter(
    (t) => t.settledOverride !== "settled" && !effectiveSnoozed(t, { now }),
  );
  const task = currentTask(taskProjects(roots, threads), key);
  const remember = enabled && task !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record only the chat actually opened, never an agent's activity timestamp
  useEffect(() => {
    if (remember)
      writeLocalStorageValue(
        VISITS_KEY,
        (prev) => [key, ...prev.filter((k) => k !== key)].slice(0, 128),
        EMPTY,
        Keys,
      );
  }, [key, remember]);
  return { enabled, focused, task, toggleFocus: () => setFocused(!focused) };
}
