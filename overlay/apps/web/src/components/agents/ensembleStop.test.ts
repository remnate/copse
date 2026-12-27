import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnsembleTask } from "./ensemble.logic";
import { currentTask, ensembleStopPlan, remoteStopPending } from "./ensembleStop";

const lead = ThreadId.make("lead");
const child = ThreadId.make("worker");
const task = (status: EnsembleTask["status"], extra: Partial<EnsembleTask> = {}) =>
  ({
    id: NodeId.make(status),
    threadId: lead,
    childThreadId: child,
    origin: "app_owned",
    status,
    ...extra,
  }) as EnsembleTask;
const remote = { threadId: child, environmentId: "remote", label: "Other" } as NonNullable<
  EnsembleTask["remoteChild"]
>;

describe("stopping a team", () => {
  it.each(["pending", "idle", "cancelled", "interrupted", "failed", "completed"] as const)(
    "keeps the active run ahead of a later %s task",
    (status) => {
      const live = task("running");
      const tasks = [live, task(status)];
      expect(currentTask(tasks)).toBe(live);
      expect(ensembleStopPlan(lead, false, [{ tasks }], true).targets).toEqual([
        { threadId: lead },
      ]);
      expect(ensembleStopPlan(lead, false, [{ tasks }], false).targets).toEqual([
        { threadId: lead, subagentId: live.id },
      ]);
    },
  );

  it("keeps the active question ahead of a queued task and the queue ahead of cancellation", () => {
    const waiting = task("waiting");
    const queued = task("pending");
    const cancelled = task("cancelled");
    expect(currentTask([waiting, queued])).toBe(waiting);
    expect(currentTask([queued, cancelled])).toBe(queued);
    expect(currentTask([task("completed"), cancelled])).toBe(cancelled);
  });

  it("sends one recursive parent stop for local and linked activity", () => {
    const linked = task("running", { childThreadId: null, remoteChild: remote });
    const members = [{ tasks: [linked] }, { tasks: [task("running")] }];
    expect(ensembleStopPlan(lead, false, members, true)).toEqual({
      targets: [{ threadId: lead }],
      unsupported: false,
    });
    expect(ensembleStopPlan(lead, true, members, false)).toEqual({
      targets: [{ threadId: lead }, { threadId: lead, subagentId: NodeId.make("running") }],
      unsupported: true,
    });
  });

  it("keeps a linked stop outstanding until T3 reconciles it", () => {
    const interrupted = task("interrupted", { childThreadId: null, remoteChild: remote });
    const pending = task("completed", {
      childThreadId: null,
      remoteChild: { ...remote, stoppedThere: false },
    });
    const ended = task("interrupted", {
      childThreadId: null,
      remoteChild: { ...remote, stoppedThere: true },
    });
    expect(remoteStopPending(interrupted)).toBe(true);
    expect(remoteStopPending(pending)).toBe(true);
    expect(remoteStopPending(ended)).toBe(false);
    expect(ensembleStopPlan(lead, false, [{ tasks: [interrupted] }], true).targets).toEqual([
      { threadId: lead },
    ]);
    expect(ensembleStopPlan(lead, false, [{ tasks: [ended] }], true).targets).toEqual([]);
  });

  it("does not silently discard an unreachable task", () => {
    expect(
      ensembleStopPlan(lead, false, [{ tasks: [task("running", { childThreadId: null })] }], true)
        .unsupported,
    ).toBe(true);
  });

  it("can stop a waiting lead even when every worker has finished", () => {
    const members = [{ tasks: [task("completed")] }];
    expect(ensembleStopPlan(lead, true, members, true).targets).toEqual([{ threadId: lead }]);
    expect(ensembleStopPlan(lead, false, members, true).targets).toEqual([]);
  });
});
