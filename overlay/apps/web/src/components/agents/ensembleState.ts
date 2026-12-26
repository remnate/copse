import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { ensembleMembers, hasEnsemble, type EnsembleMember } from "./ensemble.logic";

export interface EnsembleSnapshot {
  readonly lead: ThreadStructure;
  readonly members: ReadonlyArray<EnsembleMember>;
  /** The agents' chats and rows by member key; a chat still loading is absent. */
  readonly chats: ReadonlyMap<string, ThreadStructure>;
  readonly shells: ReadonlyMap<string, EnvironmentThreadShell>;
}

const ensembleAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): EnsembleSnapshot | null => {
    const lead = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    if (lead === undefined) return null;
    const chats = new Map<string, ThreadStructure>();
    const shells = new Map<string, EnvironmentThreadShell>();
    for (const member of ensembleMembers(lead)) {
      if (member.threadId === null) continue;
      const memberRef = { environmentId: ref.environmentId, threadId: member.threadId };
      const chat = get(environmentThreadDetails.quietThreadAtom(memberRef))?.projection;
      const shell = get(environmentThreadShells.quietThreadShellAtom(memberRef));
      if (chat !== undefined) chats.set(member.key, chat);
      if (shell !== null) shells.set(member.key, shell);
    }
    return { lead, members: ensembleMembers(lead, chats), chats, shells };
  }).pipe(Atom.withLabel(`web-ensemble:${key}`));
});

/** The lead's chat with the chats of the agents it gave work to, or null while it loads. */
export function useEnsemble(leadRef: ScopedThreadRef): EnsembleSnapshot | null {
  return useAtomValue(ensembleAtomFamily(threadKey(leadRef)));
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
