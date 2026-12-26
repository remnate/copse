import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Equal from "effect/Equal";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { draftSendState } from "./chatViewSend";
import { watchComposerSendEdits } from "./preparingComposerImages";

const HOLD_MS = 15_000;

type Intent = {
  readonly target: ScopedThreadRef;
  readonly revision: object;
  readonly state: "reconnecting" | "syncing" | "ready";
};

type Waiting = {
  readonly targetKey: string;
  readonly check: () => void;
  readonly cancel: () => void;
};

/**
 * Only an Enter that has not yet reached onSend may wait. The editor keeps
 * ownership of the draft. A route change or any edit revokes that intent.
 */
export function useReconnectSubmit(
  targetKey: string,
  read: () => Intent | null,
  submit: () => void,
) {
  const gt = useGT();
  const pending = useRef<Waiting | null>(null);
  const current = useStableCallback(read);
  const submitLatest = useStableCallback(submit);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a held Enter belongs to this mounted editor and route only
  useLayoutEffect(
    () => () => {
      if (pending.current?.targetKey === targetKey) pending.current.cancel();
    },
    [targetKey],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wait for the editor and the live thread to commit on reconnect
  useLayoutEffect(() => {
    const wait = pending.current;
    if (wait) queueMicrotask(wait.check);
  });

  return useStableCallback(() => {
    if (pending.current) return true;
    const original = current();
    if (original?.state !== "reconnecting" || navigator.onLine === false) return false;
    const key = scopedThreadKey(original.target);
    const lock = draftSendState(key).sendInFlight;
    if (key !== targetKey || lock.current) return false;

    const finishWatching = watchComposerSendEdits(original.target);
    const deadline = Date.now() + HOLD_MS;
    const settle = (reason: "submit" | "cancel" | "changed" | "timeout") => {
      if (pending.current !== wait) return;
      pending.current = null;
      window.clearTimeout(timer);
      window.removeEventListener("offline", cancel);
      lock.current = false;
      const untouched = finishWatching() === "ready";
      toastManager.close(toastId);
      if (reason === "submit" && untouched) {
        submitLatest();
      } else if (reason !== "cancel") {
        toastManager.add({
          type: "warning",
          title: gt`Message not sent`,
          description: gt`Your draft was kept. Review it and send again.`,
        });
      }
    };
    const cancel = () => settle("cancel");
    const wait: Waiting = {
      targetKey,
      cancel,
      check: () => {
        if (pending.current !== wait) return;
        if (Date.now() >= deadline) return settle("timeout");
        const next = current();
        if (
          !next ||
          navigator.onLine === false ||
          scopedThreadKey(next.target) !== key ||
          !Equal.equals(original.revision, next.revision)
        )
          return settle("changed");
        if (next.state === "ready") settle("submit");
      },
    };
    pending.current = wait;
    lock.current = true;
    const timer = window.setTimeout(() => settle("timeout"), HOLD_MS);
    window.addEventListener("offline", cancel);
    const toastId = toastManager.add({
      ...stackedThreadToast({
        type: "info",
        title: gt`Waiting to reconnect`,
        description: gt`Will send once if the chat reconnects within 15 seconds. Editing cancels.`,
        actionProps: { children: gt`Cancel`, onClick: cancel },
        timeout: 0,
        priority: "high",
      }),
      onClose: cancel,
    });
    return true;
  });
}
