import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { EnsembleTask } from "./ensemble.logic";
import {
  currentTask,
  ensembleStopPlan,
  heldRunTarget,
  remoteStopPending,
  remoteStopState,
} from "./ensembleStop";

const lead = ThreadId.make("lead");
const child = ThreadId.make("worker");
const at = (minute: number) => DateTime.makeUnsafe(minute * 60_000);
const task = (status: EnsembleTask["status"], extra: Partial<EnsembleTask> = {}) =>
  ({
    id: NodeId.make(status),
    threadId: lead,
    childThreadId: child,
    origin: "app_owned",
    status,
    completedAt: null,
    updatedAt: at(0),
    ...extra,
  }) as EnsembleTask;
const remote = { threadId: child, environmentId: "remote", label: "Other" } as NonNullable<
  EnsembleTask["remoteChild"]
>;

describe("reordered follow-ups", () => {
  const a = task("completed", {
    id: NodeId.make("A"),
    startedAt: at(1),
    completedAt: at(5),
    updatedAt: at(5),
  });
  const b = task("completed", {
    id: NodeId.make("B"),
    startedAt: at(2),
    completedAt: at(4),
    updatedAt: at(6),
  });

  it.each(["completed", "failed", "cancelled", "interrupted"] as const)(
    "selects the last finish (%s) even when B was sent and updated later",
    (status) => {
      const last = { ...a, status };
      const tasks = [last, b];
      expect(currentTask(tasks)).toBe(last);
      expect(ensembleStopPlan(lead, false, [{ tasks }], true).targets).toEqual([]);
    },
  );

  it("breaks equal completion times by submission order", () => {
    expect(currentTask([{ ...a, completedAt: b.completedAt }, b])).toBe(b);
  });

  it("keeps a known finish ahead of a missing timestamp and behind held work", () => {
    const held = task("idle");
    expect(currentTask([a, { ...b, completedAt: null }])).toBe(a);
    expect(currentTask([held, a, b])).toBe(held);
  });

  it.each(["running", "waiting", "pending"] as const)(
    "stops A while it is %s even after B finished",
    (status) => {
      const live = { ...a, status, completedAt: null };
      const held = task("idle");
      const tasks = [live, held, b];
      expect(currentTask(tasks)).toBe(live);
      expect(ensembleStopPlan(lead, false, [{ tasks }], false)).toEqual({
        targets: [{ threadId: lead, subagentId: live.id }],
        unsupported: false,
      });
      expect(
        heldRunTarget(tasks, [
          { id: RunId.make("held"), delegatedTaskId: held.id, status: "queued", queueHeld: true },
        ]),
      ).toBeNull();
    },
  );

  it("keeps an outstanding remote stop visible even after another task finished", () => {
    const tasks = [
      { ...a, childThreadId: null, remoteChild: remote },
      { ...b, childThreadId: null, remoteChild: { ...remote, stoppedThere: false } },
    ];
    expect(currentTask(tasks).id).toBe(a.id);
    expect(remoteStopState(tasks)).toBe("pending");
    expect(ensembleStopPlan(lead, false, [{ tasks }], true)).toEqual({
      targets: [{ threadId: lead }],
      unsupported: false,
    });
    expect(ensembleStopPlan(lead, false, [{ tasks }], false)).toEqual({
      targets: [],
      unsupported: true,
    });
  });
});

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

  it.each(["cancelled", "interrupted"] as const)(
    "keeps %s unconfirmed after T3 gives up retrying a linked stop",
    (status) => {
      const request = task(status, { childThreadId: null, remoteChild: remote });
      const settled = { ...request, remoteChild: { ...remote, stoppedThere: true } };
      expect(remoteStopState([request])).toBe("pending");
      expect(remoteStopState([settled])).toBe("unconfirmed");
      expect(ensembleStopPlan(lead, false, [{ tasks: [settled] }], true)).toEqual({
        targets: [],
        unsupported: false,
      });
      expect(remoteStopState([{ ...settled, remoteResultRunId: RunId.make("ended") }])).toBeNull();
      expect(
        remoteStopState([
          {
            ...settled,
            remoteResultRunId: RunId.make("earlier"),
            remoteChild: { ...settled.remoteChild, stopCount: 1 },
          },
        ]),
      ).toBe("unconfirmed");
      expect(remoteStopState([settled, task("running")])).toBeNull();
    },
  );

  it("keeps a normal remote result separate from stop attempts", () => {
    const completed = task("completed", {
      childThreadId: null,
      remoteChild: { ...remote, stoppedThere: true },
    });
    expect(remoteStopState([completed])).toBeNull();
    expect(
      remoteStopState([{ ...completed, remoteChild: { ...remote, stoppedThere: false } }]),
    ).toBe("pending");
    expect(remoteStopState([task("interrupted")])).toBeNull();
  });

  it("targets only the held local run assigned to this child task", () => {
    const held = task("idle");
    const run = {
      id: RunId.make("held-run"),
      delegatedTaskId: held.id,
      status: "queued" as const,
      queueHeld: true,
    };
    expect(heldRunTarget([held], [run])).toEqual({ threadId: child, runId: run.id });
    expect(heldRunTarget([held, task("cancelled")], [run])).toEqual({
      threadId: child,
      runId: run.id,
    });
    expect(heldRunTarget([held], undefined)).toBeNull();
    expect(heldRunTarget([held], [{ ...run, delegatedTaskId: NodeId.make("other") }])).toBeNull();
    expect(heldRunTarget([held], [{ ...run, queueHeld: false }])).toBeNull();
    expect(heldRunTarget([held], [{ ...run, status: "running" }])).toBeNull();
    expect(heldRunTarget([held], [run, { ...run, id: RunId.make("duplicate") }])).toBeNull();
    expect(heldRunTarget([task("running"), held], [run])).toBeNull();
    expect(
      heldRunTarget([{ ...held, childThreadId: null, remoteChild: remote }], [run]),
    ).toBeNull();
    expect(ensembleStopPlan(lead, false, [{ tasks: [held] }], true).targets).toEqual([]);
  });

  it("stops a live child even if its lead still has only the old completed task", () => {
    const members = [{ tasks: [task("completed")], childActive: true }];
    expect(ensembleStopPlan(lead, false, members, true)).toEqual({
      targets: [{ threadId: lead }],
      unsupported: false,
    });
    expect(ensembleStopPlan(lead, false, members, false)).toEqual({
      targets: [{ threadId: child }],
      unsupported: false,
    });
  });

  it("can stop a waiting lead even when every worker has finished", () => {
    const members = [{ tasks: [task("completed")] }];
    expect(ensembleStopPlan(lead, true, members, true).targets).toEqual([{ threadId: lead }]);
    expect(ensembleStopPlan(lead, false, members, true).targets).toEqual([]);
  });
});
