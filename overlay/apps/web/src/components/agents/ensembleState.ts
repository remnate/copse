import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import {
  ensembleMembers,
  ensemblePlan,
  guardCommand,
  hasEnsemble,
  type EnsembleMember,
} from "./ensemble.logic";

import { expandTask } from "./ensembleSession";
import { createHistoryLoader, type HistoryPage } from "./ensembleHistory";

type BoardThread = ThreadStructure & { readonly historyIncomplete?: boolean };
export interface EnsembleSnapshot {
  readonly pages: readonly HistoryPage[];
  readonly retryHistory?: () => void;
  readonly lead: BoardThread;
  readonly plan: ReturnType<typeof ensemblePlan>;
  readonly members: ReadonlyArray<EnsembleMember>;
  /** The agents' chats and rows by member key; a chat still loading is absent. */
  readonly chats: ReadonlyMap<string, BoardThread>;
  readonly shells: ReadonlyMap<string, EnvironmentThreadShell>;
}

const ensembleAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): EnsembleSnapshot | null => {
    const pages: HistoryPage[] = [];
    const read = (target: ScopedThreadRef): BoardThread | undefined => {
      const projection = get(environmentThreadDetails.quietThreadAtom(target))?.projection;
      if (!projection) return;
      const history = get(environmentThreadDetails.historyAtom(target));
      const gap = history.gaps?.[0];
      const anchor = projection.turnItems.find((item) => item.deferredWork !== undefined);
      const incomplete = Boolean(gap || anchor || history.hasMoreHistory);
      if (anchor?.deferredWork)
        pages.push({ ...target, workAnchorId: anchor.id, cursor: anchor.deferredWork.cursor });
      else if (gap) pages.push({ ...target, gapSeamItemId: gap.seamItemId, cursor: gap.cursor });
      else if (history.hasMoreHistory && history.historyCursor)
        pages.push({ ...target, cursor: history.historyCursor });
      // The projection normally omits stdout. Resolve only potentially relevant
      // guarded commands and compacted task descriptions, never the entire work log.
      const expanded = new Map<string, ThreadStructure["subagents"][number]>();
      const turnItems = projection.turnItems.map((item) => {
        const isTask =
          target.threadId === ref.threadId &&
          item.type === "subagent" &&
          (item.promptOmitted || item.resultOmitted);
        const isGuard =
          item.type === "command_execution" &&
          item.exitCode === undefined &&
          item.outputOmitted &&
          item.status === "completed" &&
          guardCommand(item.input);
        if (item.type !== "subagent" && item.type !== "command_execution") return item;
        if (!isTask && !isGuard) return item;
        const detail = AsyncResult.getOrElse(
          get(
            orchestrationEnvironment.turnItem({
              environmentId: target.environmentId,
              input: {
                threadId: target.threadId,
                itemId: item.id,
                revision: turnItemDetailRevision(item),
              },
            }),
          ),
          () => null,
        )?.item;
        if (!detail || detail.id !== item.id || detail.runId !== item.runId) return item;
        if (
          item.type === "subagent" &&
          detail.type === "subagent" &&
          detail.subagentId === item.subagentId
        ) {
          const task = projection.subagents.find((t) => t.id === item.subagentId);
          if (task && task.status === detail.status)
            expanded.set(task.id, expandTask(task, detail));
        }
        if (
          item.type === "command_execution" &&
          detail.type === "command_execution" &&
          detail.input === item.input &&
          detail.status === item.status &&
          detail.output !== undefined &&
          !detail.outputOmitted
        )
          return { ...item, output: detail.output, outputOmitted: false };
        return item;
      });
      return {
        ...projection,
        historyIncomplete: incomplete,
        turnItems,
        subagents:
          expanded.size > 0
            ? projection.subagents.map((t) => expanded.get(t.id) ?? t)
            : projection.subagents,
      };
    };
    const lead = read(ref);
    if (lead === undefined) return null;
    const chats = new Map<string, BoardThread>();
    const shells = new Map<string, EnvironmentThreadShell>();
    const plan = ensemblePlan(lead);
    for (const member of ensembleMembers({ subagents: lead.subagents })) {
      if (member.threadId === null) continue;
      const memberRef = { environmentId: ref.environmentId, threadId: member.threadId };
      const chat = read(memberRef);
      const shell = get(environmentThreadShells.quietThreadShellAtom(memberRef));
      if (chat !== undefined) chats.set(member.key, chat);
      if (shell !== null) shells.set(member.key, shell);
    }
    return {
      lead,
      plan,
      members: ensembleMembers(lead, chats, plan),
      chats,
      shells,
      pages,
    };
  }).pipe(Atom.withLabel(`web-ensemble:${key}`));
});

/** The lead's chat with the chats of the agents it gave work to, or null while it loads. */
export function useEnsemble(leadRef: ScopedThreadRef): EnsembleSnapshot | null {
  const snapshot = useAtomValue(ensembleAtomFamily(threadKey(leadRef)));
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const [blocked, setBlocked] = useState(false);
  const [loader] = useState(() => createHistoryLoader(setBlocked));
  const pages = snapshot?.pages;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep server history requests in sync with the gaps visible on this board.
  useEffect(() => {
    loader.sync(pages ?? [], ({ environmentId, threadId, workAnchorId, gapSeamItemId }, signal) =>
      load(
        {
          environmentId,
          input: {
            threadId,
            ...(workAnchorId
              ? { workAnchorId }
              : gapSeamItemId
                ? { gapSeamItemId }
                : { throughStart: true }),
          },
        },
        { signal },
      ),
    );
  }, [pages, loader, load]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release outstanding requests and retry timers when the board closes.
  useEffect(() => loader.dispose, [loader]);
  return snapshot && blocked ? { ...snapshot, retryHistory: loader.retry } : snapshot;
}

const hasEnsembleAtomFamily = Atom.family((key: string) =>
  Atom.make((get) => {
    const chat = get(environmentThreadDetails.quietThreadAtom(parseThreadKey(key)))?.projection;
    return chat !== undefined && hasEnsemble(chat);
  }).pipe(Atom.withLabel(`web-has-ensemble:${key}`)),
);

export function useHasEnsemble(threadRef: ScopedThreadRef): boolean {
  return useAtomValue(hasEnsembleAtomFamily(threadKey(threadRef)));
}
