import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export interface HistoryPage extends ScopedThreadRef {
  readonly cursor: string;
  readonly workAnchorId?: string;
  readonly gapSeamItemId?: string;
}

type Load = (page: HistoryPage, signal: AbortSignal) => Promise<unknown>;

/** Each chat has one independent cursor. Only a change of cursor proves progress:
 * busy, errors, and even an acknowledged load can leave the same gap visible. */
export function createHistoryLoader(onBlocked: (blocked: boolean) => void) {
  const jobs = new Map<string, { cancel: () => void; retry?: () => void }>();
  let blocked = false;
  function notify() {
    const next = [...jobs.values()].some((job) => job.retry !== undefined);
    if (next === blocked) return;
    blocked = next;
    onBlocked(next);
  }

  function start(key: string, page: HistoryPage, load: Load) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const request = () => {
      attempts++;
      void load(page, controller.signal).then(settled, settled);
    };
    function settled() {
      if (controller.signal.aborted) return;
      // Give a successful page time to reach the projection before looking again.
      timer = setTimeout(() => {
        if (attempts < 3) request();
        else {
          jobs.set(key, {
            cancel,
            retry: () => {
              attempts = 0;
              jobs.set(key, { cancel });
              request();
            },
          });
          notify();
        }
      }, attempts * 500);
    }
    function cancel() {
      controller.abort();
      clearTimeout(timer);
    }
    jobs.set(key, { cancel });
    request();
  }

  return {
    sync(pages: readonly HistoryPage[], load: Load) {
      const active = new Set<string>();
      for (const page of pages) {
        const key = JSON.stringify([
          page.environmentId,
          page.threadId,
          page.cursor,
          page.workAnchorId,
          page.gapSeamItemId,
        ]);
        active.add(key);
        if (!jobs.has(key)) start(key, page, load);
      }
      for (const [key, job] of jobs) {
        if (active.has(key)) continue;
        job.cancel();
        jobs.delete(key);
      }
      notify();
    },
    retry() {
      for (const job of jobs.values()) job.retry?.();
      notify();
    },
    dispose() {
      for (const job of jobs.values()) job.cancel();
      jobs.clear();
    },
  };
}
