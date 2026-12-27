import { expect, it } from "vite-plus/test";
import { leadSendBlocked, loadIssue, expandTask } from "./ensembleSession";
import type { EnsembleTask } from "./ensemble.logic";

it("keeps Enter from releasing a paused lead queue or racing Stop", () => {
  expect(leadSendBlocked([], true)).toBe(true);
  expect(leadSendBlocked([{ status: "queued", queueHeld: true }], false)).toBe(true);
  expect(leadSendBlocked([{ status: "queued", queueHeld: false }], false)).toBe(false);
  expect(leadSendBlocked([{ status: "cancelled", queueHeld: true }], false)).toBe(false);
});

it("shows an unavailable state for a failed initial load without discarding a ready chat on disconnect", () => {
  const input = { ready: false, failed: false, deleted: false, offline: false, delayed: false };
  expect(loadIssue(input)).toBeNull();
  for (const key of ["offline", "deleted", "failed", "delayed"])
    expect(loadIssue({ ...input, [key]: true })).toBe(key);
  expect(loadIssue({ ...input, ready: true, offline: true })).toBeNull();
  expect(loadIssue({ ...input, ready: true, deleted: true })).toBe("deleted");
});

it("clears omission markers only when each full body arrives", () => {
  const summary = {
    prompt: "",
    promptOmitted: true,
    result: "preview",
    resultOmitted: true,
  } as EnsembleTask;
  const first = expandTask(summary, { prompt: "Check", result: null });
  expect(first.promptOmitted).toBeUndefined();
  expect(first.resultOmitted).toBe(true);
  const second = expandTask(first, { prompt: "", result: "Final verdict" });
  expect(second.resultOmitted).toBeUndefined();
  expect(second.result).toBe("Final verdict");
  expect(summary.resultOmitted).toBe(true);
  expect(expandTask(summary, { prompt: "", result: "preview", resultOmitted: true })).toEqual(
    summary,
  );
});
