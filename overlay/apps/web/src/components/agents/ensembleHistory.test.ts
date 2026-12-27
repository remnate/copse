import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createHistoryLoader, type HistoryPage } from "./ensembleHistory";

const lead: HistoryPage = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("lead"),
  cursor: "first",
};
const child = { ...lead, threadId: ThreadId.make("worker"), workAnchorId: "fold" };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("retries busy, failed and nonadvancing pages without blocking another thread", async () => {
  const onBlocked = vi.fn();
  const loader = createHistoryLoader(onBlocked);
  const load = vi.fn(async (page: HistoryPage) => {
    if (page === child) return { _tag: "loaded" };
    return { _tag: "busy" };
  });
  loader.sync([lead, child], load);
  expect(load).toHaveBeenCalledTimes(2);
  loader.sync([lead], load);
  load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ _tag: "loaded" });
  await vi.runAllTimersAsync();
  expect(load).toHaveBeenCalledTimes(4);
  expect(onBlocked).toHaveBeenLastCalledWith(true);
  loader.sync([{ ...lead }], load);
  await vi.runAllTimersAsync();
  expect(load).toHaveBeenCalledTimes(4);
  loader.retry();
  expect(load).toHaveBeenCalledTimes(5);
  expect(onBlocked).toHaveBeenLastCalledWith(false);
  loader.sync([], load);
  await vi.runAllTimersAsync();
  expect(load).toHaveBeenCalledTimes(5);
});

it("keeps one in-flight request per cursor and cancels stale work on change and disposal", async () => {
  const onBlocked = vi.fn();
  const loader = createHistoryLoader(onBlocked);
  const signals: AbortSignal[] = [];
  const load = vi.fn(async (_page: HistoryPage, signal: AbortSignal) => {
    signals.push(signal);
  });
  loader.sync([child], load);
  loader.sync([{ ...child }], load);
  expect(load).toHaveBeenCalledTimes(1);
  loader.sync([{ ...child, cursor: "second" }], load);
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(3);
  loader.dispose();
  expect(signals[1]?.aborted).toBe(true);
  await vi.runAllTimersAsync();
  expect(onBlocked).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(3);
});
