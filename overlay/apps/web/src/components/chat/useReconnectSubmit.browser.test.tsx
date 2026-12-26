import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import { draftSendState } from "./chatViewSend";
import { useReconnectSubmit } from "./useReconnectSubmit";

const target = scopeThreadRef(EnvironmentId.make("host"), ThreadId.make("before-send"));
const key = scopedThreadKey(target);
const other = scopeThreadRef(target.environmentId, ThreadId.make("other"));

function Probe({
  ready,
  submit,
  changed,
  blocked,
  route = target,
}: {
  ready: boolean;
  submit: () => void;
  changed?: boolean;
  blocked?: boolean;
  route?: typeof target;
}) {
  const hold = useReconnectSubmit(
    scopedThreadKey(route),
    () =>
      blocked
        ? null
        : {
            target: route,
            state: ready ? "ready" : "reconnecting",
            revision: { model: changed ? "model-b" : "model-a", prompt: "test" },
          },
    submit,
  );
  return (
    <button type="button" onClick={() => hold()}>
      Go
    </button>
  );
}

it("one explicit submission survives reconnect, repeated Enter and later connection flaps", async () => {
  using _online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const submit = vi.fn();
  await using screen = await render(<Probe ready={false} submit={submit} />, { router: false });
  const press = () => screen.container.querySelector("button")!.click();
  await act(() => {
    press();
    press();
  });
  expect(draftSendState(key).sendInFlight.current).toBe(true);
  expect(submit).not.toHaveBeenCalled();
  await screen.rerender(<Probe ready submit={submit} />);
  await screen.rerender(<Probe ready={false} submit={submit} />);
  await screen.rerender(<Probe ready submit={submit} />);
  expect(submit).toHaveBeenCalledOnce();
  expect(draftSendState(key).sendInFlight.current).toBe(false);
});

it("cancels on draft edits, another route, model, or pending question", async () => {
  using _online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const submit = vi.fn();
  const drafts = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => drafts.clearComposerContent(target) };
  await using screen = await render(<Probe ready={false} submit={submit} />, { router: false });
  const press = () => screen.container.querySelector("button")!.click();
  await act(() => {
    drafts.setPrompt(target, "test");
    press();
    drafts.setPrompt(target, "edit");
    drafts.setPrompt(target, "test");
  });
  await screen.rerender(<Probe ready submit={submit} />);
  for (const change of [{ route: other }, { changed: true }, { blocked: true }]) {
    await screen.rerender(<Probe ready={false} submit={submit} />);
    await act(press);
    expect(draftSendState(key).sendInFlight.current).toBe(true);
    await screen.rerender(<Probe ready submit={submit} {...change} />);
    expect(draftSendState(key).sendInFlight.current).toBe(false);
  }
  expect(submit).not.toHaveBeenCalled();
  expect(drafts.getComposerDraft(target)?.prompt).toBe("test");
});

it("releases the route lock on cancellation, expiry and unmount without submitting", async () => {
  using _online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  using notices = vi.spyOn(toastManager, "add");
  const submit = vi.fn();
  await using screen = await render(<Probe ready={false} submit={submit} />, { router: false });
  using _timers = fakeTimers();
  const press = () => screen.container.querySelector("button")!.click();
  const lock = draftSendState(key).sendInFlight;
  await act(press);
  const toast = notices.mock.calls.at(-1)?.[0];
  expect(toast?.actionProps?.children).toBe("Cancel");
  await act(() => {
    toast?.actionProps?.onClick?.({} as never);
  });
  expect(lock.current).toBe(false);
  await act(press);
  await act(() => vi.advanceTimersByTime(15_000));
  expect(lock.current).toBe(false);
  await screen.rerender(<Probe ready submit={submit} />);
  await screen.rerender(<Probe ready={false} submit={submit} />);
  await act(press);
  expect(lock.current).toBe(true);
  await screen.rerender(<></>);
  expect(lock.current).toBe(false);
  expect(submit).not.toHaveBeenCalled();
});
