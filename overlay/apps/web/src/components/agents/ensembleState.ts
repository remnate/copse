import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { ensembleMembers, guardCommand, hasEnsemble, type EnsembleMember } from "./ensemble.logic";

interface HistoryPage {
  readonly threadId: ScopedThreadRef["threadId"];
  readonly cursor: string;
  readonly workAnchorId?: string;
  readonly gapSeamItemId?: string;
}
type BoardThread = ThreadStructure & { readonly historyIncomplete?: boolean };
export interface EnsembleSnapshot {
  readonly page?: HistoryPage;
  readonly lead: BoardThread;
  readonly members: ReadonlyArray<EnsembleMember>;
  /** The agents' chats and rows by member key; a chat still loading is absent. */
  readonly chats: ReadonlyMap<string, BoardThread>;
  readonly shells: ReadonlyMap<string, EnvironmentThreadShell>;
}

const ensembleAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): EnsembleSnapshot | null => {
    let page: HistoryPage | undefined;
    const read = (target: ScopedThreadRef): BoardThread | undefined => {
      const projection = get(environmentThreadDetails.quietThreadAtom(target))?.projection;
      if (!projection) return;
      const history = get(environmentThreadDetails.historyAtom(target));
      const gap = history.gaps?.[0];
      const anchor = projection.turnItems.find((item) => item.deferredWork !== undefined);
      const incomplete = Boolean(gap || anchor || history.hasMoreHistory);
      if (!page && !history.loading && !history.error) {
        const threadId = target.threadId;
        if (anchor?.deferredWork)
          page = { threadId, workAnchorId: anchor.id, cursor: anchor.deferredWork.cursor };
        else if (gap) page = { threadId, gapSeamItemId: gap.seamItemId, cursor: gap.cursor };
        else if (history.hasMoreHistory && history.historyCursor)
          page = { threadId, cursor: history.historyCursor };
      }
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
            expanded.set(task.id, {
              ...task,
              prompt: detail.prompt || task.prompt,
              result: detail.result ?? task.result,
            });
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
    for (const member of ensembleMembers(lead)) {
      if (member.threadId === null) continue;
      const memberRef = { environmentId: ref.environmentId, threadId: member.threadId };
      const chat = read(memberRef);
      const shell = get(environmentThreadShells.quietThreadShellAtom(memberRef));
      if (chat !== undefined) chats.set(member.key, chat);
      if (shell !== null) shells.set(member.key, shell);
    }
    return {
      lead,
      members: ensembleMembers(lead, chats),
      chats,
      shells,
      ...(page ? { page } : {}),
    };
  }).pipe(Atom.withLabel(`web-ensemble:${key}`));
});

/** The lead's chat with the chats of the agents it gave work to, or null while it loads. */
export function useEnsemble(leadRef: ScopedThreadRef): EnsembleSnapshot | null {
  const snapshot = useAtomValue(ensembleAtomFamily(threadKey(leadRef)));
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const request = useEffectEvent((page: HistoryPage) => {
    const { workAnchorId, gapSeamItemId, threadId } = page;
    void load({
      environmentId: leadRef.environmentId,
      input: {
        threadId,
        ...(workAnchorId
          ? { workAnchorId }
          : gapSeamItemId
            ? { gapSeamItemId }
            : { throughStart: true }),
      },
    });
  });
  const requested = useRef(new Set<string>());
  const page = snapshot?.page;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expand each server history cursor once while its board is mounted.
  useEffect(() => {
    if (!page) return;
    const key = JSON.stringify([leadRef.environmentId, page.threadId, page.cursor]);
    if (requested.current.has(key)) return;
    requested.current.add(key);
    request(page);
  }, [page, leadRef.environmentId]);
  return snapshot;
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
