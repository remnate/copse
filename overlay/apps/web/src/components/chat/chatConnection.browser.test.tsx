import { NodeId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { runningProviderRetry, useChatConnectionNotice } from "./chatConnection";

function Notice(props: Partial<Parameters<typeof useChatConnectionNotice>[0]>) {
  const { activity, banner } = useChatConnectionNotice({
    phase: "connected",
    retry: null,
    pendingMessageId: undefined,
    unreadSteerId: undefined,
    ...props,
  });
  return (
    <>
      <div data-activity="">{activity}</div>
      {banner ? (
        <div role="alert">
          {banner.title} {banner.description} {banner.actions}
        </div>
      ) : null}
    </>
  );
}

it("reports a lost network even when the local server stays connected and clears it on return", async () => {
  using online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await using screen = await render(<Notice />);
  expect(screen.container.textContent).toBe("");
  online.mockReturnValue(false);
  await act(() => {
    window.dispatchEvent(new Event("offline"));
  });
  expect(screen.container.querySelector("[data-activity]")?.textContent).toBe(
    "This device is offline",
  );
  expect(screen.container.querySelector('[role="alert"]')?.textContent).toContain("Cloud agents");
  online.mockReturnValue(true);
  await act(() => {
    window.dispatchEvent(new Event("online"));
  });
  expect(screen.container.textContent).toBe("");
});

it("only presents an active retry from this run's root, distinct from server reconnection", async () => {
  const fixture = makeStreamingTimelineFixture();
  const id = fixture.runId;
  const rootNodeId = NodeId.make("root");
  const runs = [{ id, rootNodeId }];
  const item = {
    ...fixture.base("retry", id, 8),
    type: "error" as const,
    nodeId: rootNodeId,
    status: "running" as const,
    failure: {
      class: "transport_error" as const,
      message: "Connection dropped",
      code: null,
      retryable: true,
    },
    retry: { attempt: 2, maxAttempts: 5, retryDelayMs: null },
    completedAt: null,
  };
  const retry = runningProviderRetry({ runs, turnItems: [item] }, id);
  expect(retry).toEqual({ connection: true, progress: "2/5" });
  expect(
    runningProviderRetry({ runs, turnItems: [{ ...item, status: "completed" }] }, id),
  ).toBeNull();
  expect(
    runningProviderRetry({ runs, turnItems: [{ ...item, nodeId: NodeId.make("child") }] }, id),
  ).toBeNull();
  expect(
    runningProviderRetry({ runs, turnItems: [{ ...item, runId: fixture.historyRunId }] }, id),
  ).toBeNull();
  expect(runningProviderRetry({ runs, turnItems: [item] }, null)).toBeNull();
  await using screen = await render(<Notice retry={retry} unreadSteerId="follow-up" />);
  expect(screen.container.textContent).toContain("Reconnecting to provider (2/5)");
  expect(screen.container.textContent).toContain("The agent has not confirmed your follow-up yet.");
  await screen.rerender(<Notice retry={{ connection: false, progress: "3" }} />);
  expect(screen.container.textContent).toContain("Retrying provider (3)");
  await screen.rerender(<Notice retry={retry} phase="reconnecting" />);
  expect(screen.container.textContent).toBe("Reconnecting");
  await screen.rerender(<Notice />);
  expect(screen.container.textContent).toBe("");
});

it("distinguishes an unacknowledged send from a follow-up the provider hasn't read", async () => {
  await using screen = await render(<Notice />);
  using _timers = fakeTimers();
  await screen.rerender(<Notice pendingMessageId="a" />);
  await act(() => vi.advanceTimersByTime(4999));
  expect(screen.container.textContent).toBe("");
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.container.textContent).toContain("Waiting for delivery confirmation");
  await screen.rerender(<Notice unreadSteerId="b" />);
  expect(screen.container.textContent).toBe("");
  await act(() => vi.advanceTimersByTime(15000));
  expect(screen.container.textContent).toContain("Waiting for the agent to confirm your follow-up");
  await screen.rerender(<Notice />);
  expect(screen.container.textContent).toBe("");
});

it("offers a manual stop only for the interrupted run, and clears it on progress", async () => {
  using online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const onStop = vi.fn();
  await using screen = await render(<Notice runKey="original" revision="a" onStop={onStop} />);
  using _timers = fakeTimers();
  online.mockReturnValue(true);
  await act(() => {
    window.dispatchEvent(new Event("online"));
  });
  await act(() => vi.advanceTimersByTime(14_999));
  expect(screen.container.querySelector("button")).toBeNull();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.container.textContent).toContain("No new activity since reconnecting");
  expect(onStop).not.toHaveBeenCalled();
  await act(() => screen.container.querySelector("button")!.click());
  expect(onStop).toHaveBeenCalledOnce();
  await screen.rerender(<Notice runKey="original" revision="b" onStop={onStop} />);
  expect(screen.container.textContent).toBe("");
  await screen.rerender(<Notice runKey="new" revision="a" onStop={onStop} />);
  await act(() => vi.advanceTimersByTime(20_000));
  expect(screen.container.textContent).toBe("");
});
