import {
  resolveThreadListStatus,
  type ThreadListStatus,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

export type AgentLinkKind = "subagent" | "delegated" | "fork";
export type AgentMapView = "running" | "recent";

export type AgentMapThread = ThreadListStatusInput &
  Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "id"
    | "lineage"
    | "delegatedFrom"
    | "archivedAt"
    | "updatedAt"
    | "runningSubagentCount"
  >;

export interface AgentMapNode<T extends AgentMapThread> {
  readonly key: string;
  readonly thread: T;
  readonly running: boolean;
  /** Running subagents the provider reports without giving them a thread of their own. */
  readonly unlistedSubagents: number;
  /** Whether it gave work to other agents, so it has an ensemble to open. */
  readonly leads: boolean;
  readonly x: number;
  readonly y: number;
}

export interface AgentMapEdge {
  readonly key: string;
  readonly kind: AgentLinkKind;
  readonly running: boolean;
  readonly path: string;
}

export interface AgentMapLayout<T extends AgentMapThread> {
  readonly nodes: ReadonlyArray<AgentMapNode<T>>;
  readonly edges: ReadonlyArray<AgentMapEdge>;
  readonly width: number;
  readonly height: number;
  readonly runningCount: number;
  readonly needsYouCount: number;
  /** Older trees left out of the recent view. */
  readonly hiddenTrees: number;
}

export const AGENT_NODE_WIDTH = 248;
export const AGENT_NODE_HEIGHT = 60;
const COLUMN_GAP = 64;
const ROW_GAP = 12;
const TREE_GAP = 28;
const MAX_RECENT_TREES = 30;
const MAX_LOADED_FAMILIES = 15;

const NEEDS_YOU = new Set<ThreadListStatus>(["approval", "input", "action", "request"]);
const RUNNING = new Set<ThreadListStatus>([...NEEDS_YOU, "preparing", "working", "waiting"]);

const mapKey = (environmentId: string, threadId: string) => `${environmentId}\u0000${threadId}`;

function parentLink(thread: AgentMapThread): { key: string; kind: AgentLinkKind } | null {
  // A task from a linked machine names its parent there; its own lineage has none.
  if (thread.delegatedFrom != null) {
    const { environmentId, threadId } = thread.delegatedFrom;
    return { key: mapKey(environmentId, threadId), kind: "delegated" };
  }
  const { parentThreadId, relationshipToParent } = thread.lineage;
  if (parentThreadId === null) return null;
  return {
    key: mapKey(thread.environmentId, parentThreadId),
    kind: relationshipToParent === "subagent" ? "subagent" : "fork",
  };
}

/**
 * The latest chats, whose finished subagents the recent view asks for: the server leaves idle
 * subagents out of the thread list, so after a reload only their family request brings them.
 */
export function recentFamilyRoots<T extends AgentMapThread>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return threads
    .filter(
      (thread) => thread.archivedAt === null && thread.lineage.relationshipToParent !== "subagent",
    )
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, MAX_LOADED_FAMILIES);
}

interface TreeEntry<T extends AgentMapThread> {
  readonly key: string;
  readonly thread: T;
  readonly running: boolean;
  parent: { readonly entry: TreeEntry<T>; readonly kind: AgentLinkKind } | null;
  readonly children: TreeEntry<T>[];
}

function isOwnAncestor<T extends AgentMapThread>(entry: TreeEntry<T>, parent: TreeEntry<T>) {
  for (let at: TreeEntry<T> | undefined = parent; at !== undefined; at = at.parent?.entry) {
    if (at === entry) return true;
  }
  return false;
}

/** Threads to draw: what runs now and the agents that started it, or every thread not archived. */
function selectThreads<T extends AgentMapThread>(
  threads: ReadonlyArray<T>,
  view: AgentMapView,
  running: ReadonlySet<string>,
): ReadonlyMap<string, T> {
  const byKey = new Map(
    threads.map((thread) => [mapKey(thread.environmentId, thread.id), thread] as const),
  );
  const shown = new Map<string, T>();
  if (view === "recent") {
    for (const [key, thread] of byKey) {
      if (thread.archivedAt === null || running.has(key)) shown.set(key, thread);
    }
    return shown;
  }
  for (const start of running) {
    let key: string | null = start;
    while (key !== null && !shown.has(key)) {
      const thread = byKey.get(key);
      if (thread === undefined) break;
      shown.set(key, thread);
      const link = parentLink(thread);
      // A fork runs on its own, so it does not bring back the chat it was copied from.
      key = link === null || link.kind === "fork" ? null : link.key;
    }
  }
  return shown;
}

function treeRecency<T extends AgentMapThread>(entry: TreeEntry<T>): number {
  return entry.children.reduce(
    (latest, child) => Math.max(latest, treeRecency(child)),
    Date.parse(entry.thread.updatedAt) || 0,
  );
}

const treeRuns = <T extends AgentMapThread>(entry: TreeEntry<T>): boolean =>
  entry.running || entry.children.some(treeRuns);

export function layoutAgentMap<T extends AgentMapThread>(
  threads: ReadonlyArray<T>,
  view: AgentMapView,
): AgentMapLayout<T> {
  const running = new Set<string>();
  let needsYouCount = 0;
  for (const thread of threads) {
    const status = resolveThreadListStatus(thread);
    if (!RUNNING.has(status)) continue;
    running.add(mapKey(thread.environmentId, thread.id));
    if (NEEDS_YOU.has(status)) needsYouCount += 1;
  }

  const entries = new Map<string, TreeEntry<T>>();
  for (const [key, thread] of selectThreads(threads, view, running)) {
    entries.set(key, { key, thread, running: running.has(key), parent: null, children: [] });
  }
  for (const entry of entries.values()) {
    const link = parentLink(entry.thread);
    const parent = link === null ? undefined : entries.get(link.key);
    if (link === null || parent === undefined || isOwnAncestor(entry, parent)) continue;
    entry.parent = { entry: parent, kind: link.kind };
    parent.children.push(entry);
  }

  const roots = [...entries.values()]
    .filter((entry) => entry.parent === null)
    // A finished chat that started nothing has no links to show.
    .filter((entry) => entry.running || entry.children.length > 0)
    .map((entry) => ({ entry, runs: treeRuns(entry), recency: treeRecency(entry) }))
    .toSorted((a, b) => Number(b.runs) - Number(a.runs) || b.recency - a.recency);
  const drawn =
    view === "recent"
      ? roots.filter((root, index) => root.runs || index < MAX_RECENT_TREES)
      : roots;

  const nodes: AgentMapNode<T>[] = [];
  const edges: AgentMapEdge[] = [];
  let nextY = 0;
  let width = 0;

  /** Places a subtree and returns its root's top: leaves stack, a parent centers on its children. */
  const place = (entry: TreeEntry<T>, depth: number): number => {
    const x = depth * (AGENT_NODE_WIDTH + COLUMN_GAP);
    const children = entry.children.toSorted(
      (a, b) => Number(treeRuns(b)) - Number(treeRuns(a)) || treeRecency(b) - treeRecency(a),
    );
    const tops = children.map((child) => place(child, depth + 1));
    let y: number;
    if (tops.length === 0) {
      y = nextY;
      nextY += AGENT_NODE_HEIGHT + ROW_GAP;
    } else {
      y = (tops[0]! + tops.at(-1)!) / 2;
    }
    for (const [index, child] of children.entries()) {
      const fromX = x + AGENT_NODE_WIDTH;
      const fromY = y + AGENT_NODE_HEIGHT / 2;
      const toY = tops[index]! + AGENT_NODE_HEIGHT / 2;
      const middle = fromX + COLUMN_GAP / 2;
      edges.push({
        key: child.key,
        kind: child.parent!.kind,
        running: child.running,
        path: `M${fromX},${fromY} C${middle},${fromY} ${middle},${toY} ${fromX + COLUMN_GAP},${toY}`,
      });
    }
    const listed = children.filter((child) => child.running && child.parent!.kind !== "fork");
    nodes.push({
      key: entry.key,
      thread: entry.thread,
      running: entry.running,
      unlistedSubagents: Math.max(0, (entry.thread.runningSubagentCount ?? 0) - listed.length),
      leads: children.some((child) => child.parent!.kind !== "fork"),
      x,
      y,
    });
    width = Math.max(width, x + AGENT_NODE_WIDTH);
    return y;
  };
  for (const { entry } of drawn) {
    place(entry, 0);
    nextY += TREE_GAP;
  }

  return {
    nodes,
    edges,
    width,
    height: Math.max(0, nextY - TREE_GAP - ROW_GAP),
    runningCount: running.size,
    needsYouCount,
    hiddenTrees: roots.length - drawn.length,
  };
}
