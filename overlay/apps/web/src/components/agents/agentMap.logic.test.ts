import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  AGENT_NODE_HEIGHT,
  layoutAgentMap,
  recentFamilyRoots,
  type AgentMapThread,
} from "./agentMap.logic";

const LOCAL = EnvironmentId.make("local");

function thread(
  id: string,
  options: {
    readonly parent?: string;
    readonly kind?: "subagent" | "fork";
    readonly running?: boolean;
    readonly approval?: boolean;
    readonly environmentId?: EnvironmentId;
    readonly delegatedFrom?: AgentMapThread["delegatedFrom"];
    readonly archived?: boolean;
    readonly subagents?: number;
    readonly updatedAt?: string;
  } = {},
): AgentMapThread {
  const parentThreadId = options.parent === undefined ? null : ThreadId.make(options.parent);
  return {
    environmentId: options.environmentId ?? LOCAL,
    id: ThreadId.make(id),
    lineage: {
      parentThreadId,
      relationshipToParent: parentThreadId === null ? null : (options.kind ?? "subagent"),
      rootThreadId: parentThreadId ?? ThreadId.make(id),
    },
    delegatedFrom: options.delegatedFrom ?? null,
    archivedAt: options.archived ? "2026-01-02T00:00:00.000Z" : null,
    updatedAt: options.updatedAt ?? "2026-01-01T00:00:00.000Z",
    runningSubagentCount: options.subagents ?? 0,
    hasPendingApprovals: options.approval ?? false,
    hasPendingUserInput: false,
    runtime: options.running
      ? ({ status: "running" } as unknown as AgentMapThread["runtime"])
      : null,
  };
}

const ids = (layout: ReturnType<typeof layoutAgentMap>) =>
  layout.nodes.map((node) => node.thread.id as string).toSorted();

describe("layoutAgentMap", () => {
  it("shows running agents with the finished threads that started them", () => {
    const layout = layoutAgentMap(
      [
        thread("root"),
        thread("middle", { parent: "root" }),
        thread("leaf", { parent: "middle", running: true }),
        thread("finished", { parent: "root" }),
        thread("unrelated"),
      ],
      "running",
    );
    expect(ids(layout)).toEqual(["leaf", "middle", "root"]);
    expect(layout.runningCount).toBe(1);
    expect(layout.edges.map((edge) => [edge.kind, edge.running])).toEqual(
      expect.arrayContaining([
        ["subagent", true],
        ["subagent", false],
      ]),
    );
  });

  it("keeps a running fork on its own but links it when its source is shown", () => {
    const fork = thread("fork", { parent: "source", kind: "fork", running: true });
    expect(ids(layoutAgentMap([thread("source"), fork], "running"))).toEqual(["fork"]);
    const both = layoutAgentMap([thread("source", { running: true }), fork], "running");
    expect(both.edges.map((edge) => edge.kind)).toEqual(["fork"]);
  });

  it("links a task to its parent on another machine", () => {
    const remote = EnvironmentId.make("remote");
    const layout = layoutAgentMap(
      [
        thread("same-id"),
        thread("same-id", {
          environmentId: remote,
          running: true,
          delegatedFrom: {
            environmentId: LOCAL,
            threadId: ThreadId.make("same-id"),
            title: "Parent",
          },
        }),
      ],
      "running",
    );
    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges.map((edge) => edge.kind)).toEqual(["delegated"]);
  });

  it("counts approvals and subagents that have no thread", () => {
    const layout = layoutAgentMap(
      [
        thread("root", { running: true, subagents: 3 }),
        thread("child", { parent: "root", approval: true }),
      ],
      "running",
    );
    expect(layout.needsYouCount).toBe(1);
    expect(layout.runningCount).toBe(2);
    expect(layout.nodes.find((node) => node.thread.id === "root")?.unlistedSubagents).toBe(2);
  });

  it("lists finished families as recent, running ones first, without archived or lone chats", () => {
    const layout = layoutAgentMap(
      [
        thread("old", { updatedAt: "2026-03-01T00:00:00.000Z" }),
        thread("old-child", { parent: "old" }),
        thread("live", { running: true }),
        thread("lone"),
        thread("gone", { archived: true }),
        thread("orphan", { parent: "gone" }),
      ],
      "recent",
    );
    expect(ids(layout)).toEqual(["live", "old", "old-child"]);
    expect(layout.nodes.find((node) => node.thread.id === "live")?.y).toBe(0);
  });

  it("never overlaps two nodes in one column", () => {
    const threads = [thread("root", { running: true })];
    for (let index = 0; index < 5; index += 1) {
      threads.push(thread(`a${index}`, { parent: "root", running: true }));
      threads.push(thread(`b${index}`, { parent: `a${index}`, running: true }));
      threads.push(thread(`c${index}`, { parent: `a${index}`, running: true }));
    }
    const layout = layoutAgentMap(threads, "running");
    expect(layout.nodes).toHaveLength(16);
    const columns = new Set(layout.nodes.map((node) => node.x));
    expect(columns.size).toBe(3);
    for (const x of columns) {
      const tops = layout.nodes
        .filter((node) => node.x === x)
        .map((node) => node.y)
        .toSorted((a, b) => a - b);
      for (let index = 1; index < tops.length; index += 1) {
        expect(tops[index]! - tops[index - 1]!).toBeGreaterThanOrEqual(AGENT_NODE_HEIGHT);
      }
      expect(tops.at(-1)! + AGENT_NODE_HEIGHT).toBeLessThanOrEqual(layout.height);
    }
  });

  it("survives threads that name each other as parent", () => {
    const layout = layoutAgentMap(
      [
        thread("a", { parent: "b", running: true }),
        thread("b", { parent: "a", running: true }),
        thread("self", { parent: "self", running: true }),
      ],
      "running",
    );
    expect(ids(layout)).toEqual(["a", "b", "self"]);
  });
});

describe("recentFamilyRoots", () => {
  it("picks the latest chats and leaves out subagents and archived ones", () => {
    const threads = [
      thread("old", { updatedAt: "2026-01-01T00:00:00.000Z" }),
      thread("new", { updatedAt: "2026-02-01T00:00:00.000Z" }),
      thread("child", { parent: "new", updatedAt: "2026-03-01T00:00:00.000Z" }),
      thread("gone", { archived: true, updatedAt: "2026-03-01T00:00:00.000Z" }),
    ];
    expect(recentFamilyRoots(threads).map((entry) => entry.id as string)).toEqual(["new", "old"]);
    const many = Array.from({ length: 40 }, (_, index) => thread(`t${index}`));
    expect(recentFamilyRoots(many)).toHaveLength(15);
  });
});
