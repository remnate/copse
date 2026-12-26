import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { taskJumpOrder, taskJumpResults } from "./taskJump.logic";
import { taskThreadKey } from "./taskNavigation.logic";

const thread = (id: number, host = "local") => ({
  environmentId: EnvironmentId.make(host),
  id: ThreadId.make(String(id)),
  title: `Макет ${id}`,
  updatedAt: `2026-10-0${id}T12:00:00Z`,
  branch: `feat/chats-${id}`,
  group: { id: "ui", name: "Интерфейс" },
  runtime: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
});
const projectName = () => "Copse";

it("puts questions first, then visits in this window and limits the empty search to six", () => {
  const recent = { ...thread(2), lastVisitedAt: "2026-10-02T13:00:00Z" };
  const visited = thread(1);
  const needsAnswer = { ...thread(3), hasPendingUserInput: true };
  const rows = [visited, recent, needsAnswer, thread(4), thread(5), thread(6), thread(7)];
  const order = taskJumpOrder(rows, [taskThreadKey(visited)]);
  expect(taskJumpResults(order, rows, " ", projectName)).toEqual([
    needsAnswer,
    visited,
    recent,
    thread(7),
    thread(6),
    thread(5),
  ]);
  expect(taskJumpResults(order, rows, "copse ИНТЕРФЕЙС chats-4 макет", projectName)).toEqual([
    thread(4),
  ]);
});

it("keeps the original order on status changes and drops missing or out-of-scope rows", () => {
  const local = thread(1);
  const remote = thread(1, "remote");
  const other = thread(2);
  const order = taskJumpOrder(
    [local, remote, other],
    [taskThreadKey(remote), taskThreadKey(other)],
  );
  const update = { ...local, hasPendingApprovals: true };
  expect(taskJumpResults(order, [update, remote], "", projectName)).toEqual([remote, update]);
  expect(taskJumpResults(order, [update, remote], "missing", projectName)).toEqual([]);
});
